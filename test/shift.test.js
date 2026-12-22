import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseShiftArgs, runShift } from '../src/shift.js';
import { drainQueue } from '../src/shift-finding.js';
import { markStep, upsertFinding } from '../src/ledger.js';
import { runOrResume } from '../src/workflow.js';

const finding = (fingerprint, tool, pkg, severity = 'MAJOR') => ({ fingerprint, tool, package: pkg, severity,
  ...(tool === 'osv' ? { ruleId: fingerprint, version: '1.0.0', fixedVersion: '1.0.1' } : {}) });

async function setupFailedFinding(dir, fp, fixAttempts = 1, checkpoint = true) {
  const state = join(dir, 'state');
  await mkdir(join(state, 'checkpoints'), { recursive: true });
  await writeFile(join(state, 'ledger.json'), JSON.stringify({ [fp]: {
    fingerprint: fp, fixAttempts, status: 'pending',
    steps: { fix: { done: true, result: { status: 'failed' } } },
  } }));
  if (checkpoint) await writeFile(join(state, 'checkpoints', `${fp}.json`), JSON.stringify({ phase: 'failed', completedNodeIds: ['input', 'fix'] }));
  return state;
}

test('shift orders sonar first, coalesces osv packages, respects cap, and writes report once on restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-shift-'));
  const old = process.env.LANTERN_STATE_DIR;
  process.env.LANTERN_STATE_DIR = join(dir, 'ledger');
  const targetDir = join(dir, 'targets', 'repo');
  await mkdir(join(targetDir, '.git'), { recursive: true });
  const calls = []; const reports = []; const events = []; let instant = new Date('2026-12-20T20:00:00Z');
  const findings = [finding('o1', 'osv', 'a', 'CRITICAL'), finding('s1', 'sonar', null, 'MAJOR'), finding('o2', 'osv', 'a', 'BLOCKER'), finding('s2', 'sonar', null, 'CRITICAL'), finding('o3', 'osv', 'b')];
  const common = { shiftId: 'shift-test', hours: 1, maxRuns: 2, once: true, clock: () => instant,
    exec: async () => ({}), scout: async () => findings, triage: async (items) => items.map((f) => ({ fingerprint: f.fingerprint, decision: 'auto-fix' })),
    runOrResume: async (f) => calls.push(f.fingerprint), clerk: async (o) => reports.push(o), sleep: async () => {}, log: async (event) => events.push(event.event) };
  try {
    await runShift(common);
    assert.ok(events.includes('shift-start'));
    assert.deepEqual(calls, ['s2', 's1']);
    assert.equal(reports.length, 1);
    instant = new Date('2026-12-20T20:01:00Z');
    await runShift(common);
    assert.ok(events.includes('shift-resume'));
    assert.equal(reports.length, 1);
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('shift keeps patrolling after the fix cap until endsAt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-cap-patrol-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = dir;
  const targetDir = join(dir, 'targets', 'repo'); await mkdir(join(targetDir, '.git'), { recursive: true });
  let instant = new Date('2026-12-20T20:00:00Z'); let scans = 0; let runs = 0; const events = [];
  try {
    await runShift({ shiftId: 'cap-patrol', hours: 1, maxRuns: 1, clock: () => instant, exec: async () => {},
      scout: async () => { scans++; return [finding('cap-fp', 'sonar', null)]; },
      triage: async (items) => items.map((f) => ({ fingerprint: f.fingerprint, decision: 'auto-fix' })),
      runOrResume: async () => { runs++; }, clerk: async () => {}, log: async (event) => events.push(event.event),
      sleep: async () => { instant = new Date('2026-12-20T21:00:00Z'); } });
    assert.equal(runs, 1);
    assert.ok(scans >= 2);
    assert.ok(events.includes('cap-reached'));
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('shift continues after a patrol error and fixes the next patrol queue', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-patrol-retry-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = dir;
  const targetDir = join(dir, 'targets', 'repo'); await mkdir(join(targetDir, '.git'), { recursive: true });
  const events = []; const fixed = []; let scans = 0; let instant = new Date('2026-12-20T20:00:00Z');
  try {
    await runShift({ shiftId: 'patrol-retry', hours: 1, clock: () => instant, exec: async () => {},
      scout: async () => { scans++; if (scans === 1) throw new Error('network unavailable\\ndetails'); return [finding('retry-fp', 'sonar', null)]; },
      triage: async (items) => items.map((f) => ({ fingerprint: f.fingerprint, decision: 'auto-fix' })),
      runOrResume: async (f) => fixed.push(f.fingerprint), clerk: async () => {},
      sleep: async () => { instant = new Date('2026-12-20T21:00:00Z'); }, log: async (event) => events.push(event) });
    assert.equal(events.filter((event) => event.event === 'patrol-error').length, 1);
    assert.match(events.find((event) => event.event === 'patrol-error').data.message, /^Patrol workflow step 'triage' did not run/);
    assert.deepEqual(fixed, ['retry-fp']);
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('failed checkpoint is archived and retried; retry is logged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-failed-retry-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = join(dir, 'state');
  const targetDir = join(process.env.LANTERN_STATE_DIR, 'targets', 'repo'); await mkdir(join(targetDir, '.git'), { recursive: true });
  const events = []; let calls = 0;
  try {
    await setupFailedFinding(dir, 'failed-fp');
    await runShift({ shiftId: 'failed-retry', once: true, maxRuns: 2, exec: async () => {},
      scout: async () => [finding('failed-fp', 'sonar', null)], triage: async (items) => items.map((f) => ({ ...f, decision: 'auto-fix' })),
      runOrResume: async () => { calls++; }, clerk: async () => {}, log: async (event) => events.push(event) });
    assert.equal(calls, 1);
    assert.deepEqual(events.find((event) => event.event === 'run').data, { retry: 2 });
    assert.equal((await readFile(join(process.env.LANTERN_STATE_DIR, 'shifts', 'failed-retry.json'), 'utf8')).includes('"tirionRuns": 1'), true);
    assert.equal((await readdir(join(process.env.LANTERN_STATE_DIR, 'checkpoints', 'failed'))).length, 1);
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('finished gate failures run Tirion again and spend the cap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-gate-retry-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = dir;
  const calls = []; const events = [];
  try {
    await mkdir(join(dir, 'checkpoints'));
    await writeFile(join(dir, 'checkpoints', 'gate-fp.json'), JSON.stringify({ phase: 'finished', completedNodeIds: ['input', 'fix', 'gate', 'record', 'final'] }));
    await writeFile(join(dir, 'ledger.json'), JSON.stringify({ 'gate-fp': {
      fingerprint: 'gate-fp', status: 'pending', lastGateStatus: 'gate-failed', gateAttempts: 1, steps: { fix: { done: false } },
    } }));
    const state = await runShift({ shiftId: 'gate-retry', once: true, maxRuns: 1, exec: async () => {},
      scout: async () => [finding('gate-fp', 'sonar', null), finding('fresh-fp', 'sonar', null)],
      triage: async (items) => items.map((entry) => ({ ...entry, decision: 'auto-fix' })),
      runOrResume: async (entry, { retry }) => { calls.push([entry.fingerprint, retry]); },
      clerk: async () => {}, log: async (event) => events.push(event) });
    assert.deepEqual(calls, [['gate-fp', true]]);
    assert.deepEqual(events.find((event) => event.event === 'run').data, { retry: 2 });
    assert.equal(state.tirionRuns, 1);
    assert.equal(events.some((event) => event.event === 'resume'), false);
    assert.equal((await readdir(join(dir, 'checkpoints', 'failed'))).length, 1);
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('a priming failure does not take the last Tirion slot from another finding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-prime-cap-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = dir;
  const calls = [];
  try {
    const result = await runShift({ shiftId: 'prime-cap', once: true, maxRuns: 1, exec: async () => {},
      scout: async () => [finding('prime-fp', 'osv', 'a'), finding('other-fp', 'osv', 'b')],
      triage: async (items) => items.map((entry) => ({ ...entry, decision: 'auto-fix' })),
      runOrResume: async (entry) => { calls.push(entry.fingerprint); return { tirionStarted: entry.fingerprint !== 'prime-fp' }; },
      clerk: async () => {}, log: async () => {} });
    assert.deepEqual(calls, ['prime-fp', 'other-fp']);
    assert.equal(result.tirionRuns, 1);
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('resume past fix does not count against Tirion cap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-resume-past-fix-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = join(dir, 'state');
  const targetDir = join(process.env.LANTERN_STATE_DIR, 'targets', 'repo'); await mkdir(join(targetDir, '.git'), { recursive: true });
  try {
    await mkdir(join(process.env.LANTERN_STATE_DIR, 'checkpoints'), { recursive: true });
    await writeFile(join(process.env.LANTERN_STATE_DIR, 'checkpoints', 'past-fix.json'), JSON.stringify({ phase: 'running', completedNodeIds: ['input', 'fix'] }));
    await runShift({ shiftId: 'past-fix', once: true, maxRuns: 1, exec: async () => {}, scout: async () => [finding('past-fix', 'sonar', null)],
      triage: async (items) => items.map((f) => ({ ...f, decision: 'auto-fix' })), runOrResume: async () => {}, clerk: async () => {}, log: async () => {} });
    const shift = JSON.parse(await readFile(join(process.env.LANTERN_STATE_DIR, 'shifts', 'past-fix.json'), 'utf8'));
    assert.equal(shift.tirionRuns, 0);
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('failed finding with two attempts is still skipped', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-gave-up-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = join(dir, 'state');
  const targetDir = join(process.env.LANTERN_STATE_DIR, 'targets', 'repo'); await mkdir(join(targetDir, '.git'), { recursive: true });
  const events = []; let calls = 0;
  try {
    await setupFailedFinding(dir, 'gave-up-fp', 2);
    await runShift({ shiftId: 'gave-up', once: true, exec: async () => {}, scout: async () => [finding('gave-up-fp', 'sonar', null)],
      triage: async (items) => items.map((f) => ({ ...f, decision: 'auto-fix' })), runOrResume: async () => { calls++; }, clerk: async () => {}, log: async (event) => events.push(event) });
    assert.equal(calls, 0);
    assert.ok(events.some((event) => event.event === 'skip' && event.data.message.includes('gave-up')));
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

test('shift heartbeat timer logs while work is active', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-heartbeat-'));
  const old = process.env.LANTERN_STATE_DIR; process.env.LANTERN_STATE_DIR = dir;
  const targetDir = join(dir, 'targets', 'repo'); await mkdir(join(targetDir, '.git'), { recursive: true });
  const events = [];
  try {
    await runShift({ shiftId: 'heartbeat', once: true, clock: () => new Date('2026-12-20T20:00:00Z'), exec: async () => {},
      scout: async () => [finding('heartbeat-fp', 'sonar', null)], triage: async (items) => items.map((f) => ({ fingerprint: f.fingerprint, decision: 'auto-fix' })), runOrResume: async () => new Promise((resolve) => setTimeout(resolve, 20)), clerk: async () => {}, sleep: async () => {}, heartbeatIntervalMs: 2, log: async (e) => events.push(e.event) });
    assert.ok(events.includes('patrol'));
    assert.ok(events.includes('heartbeat'));
    assert.ok(events.includes('shift-stop'));
  } finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
});

async function tempShift(run) {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-shift-t13-'));
  const old = process.env.LANTERN_STATE_DIR;
  process.env.LANTERN_STATE_DIR = dir;
  const events = [];
  const common = { maxRuns: 10, exec: async () => {}, clerk: async () => {}, log: async (event) => events.push(event),
    triage: async (items) => items.map(({ fingerprint }) => ({ fingerprint, decision: 'auto-fix' })) };
  try { await run(dir, events, common); }
  finally { if (old === undefined) delete process.env.LANTERN_STATE_DIR; else process.env.LANTERN_STATE_DIR = old; await rm(dir, { recursive: true, force: true }); }
}

test('shift logs the failed Omega gate step and resumes it after both caps without running Tirion again', () => tempShift(async (dir, events, common) => {
  const item = finding('failed-sonar', 'sonar', null);
  await upsertFinding(item);
  let gates = 0;
  const fixes = [];
  const options = { ...common, shiftId: 'failed-sonar', once: true, maxRuns: 1, maxPerPatrol: 1, scout: async () => [item],
    runOrResume: (entry, workflow) => runOrResume(entry, { ...workflow,
      fix: async () => {
        fixes.push(entry.fingerprint);
        const result = { status: 'fixed' };
        await markStep(entry.fingerprint, 'fix', result);
        return result;
      },
      gate: async () => {
        gates++;
        if (gates === 1) throw new Error('fetch failed');
        const result = { status: 'opened', url: '/pull/1' };
        await markStep(entry.fingerprint, 'gate', result);
        return result;
      },
    }) };
  assert.equal((await runShift(options)).tirionRuns, 1);
  const checkpoint = join(dir, 'checkpoints', `${item.fingerprint}.json`);
  assert.equal(JSON.parse(await readFile(checkpoint)).phase, 'failed');
  const error = events.find((event) => event.event === 'finding-error');
  assert.equal(error.data.step, 'gate');
  assert.match(error.data.message, /fetch failed/);
  const resumed = await runShift({ ...options, maxPerPatrol: 0 });
  assert.equal(resumed.tirionRuns, 1);
  assert.equal(gates, 2);
  assert.deepEqual(fixes, [item.fingerprint]);
  assert.match(events.find((event) => event.event === 'resume').data.message, /at step=gate/);
  assert.equal(JSON.parse(await readFile(checkpoint)).phase, 'finished');
}));

test('patrol cap spreads work and counts retries, independent of the shift cap', () => tempShift(async (_dir, events, common) => {
  const items = ['retry', 'one', 'two', 'three'].map((fp) => finding(fp, 'sonar', null));
  const calls = [];
  let now = new Date('2026-12-20T20:00:00Z');
  let patrol = 0;
  const state = await runShift({ ...common, shiftId: 'spread', hours: 1, maxRuns: 3, maxPerPatrol: 2, clock: () => now,
    sleep: async () => { now = new Date(now.getTime() + 30 * 60_000); },
    scout: async () => { patrol++; return items; },
    runOrResume: async ({ fingerprint }, { retry }) => {
      calls.push([patrol, fingerprint, retry]);
      await upsertFinding({ fingerprint });
      if (fingerprint === 'retry' && patrol === 1) await markStep(fingerprint, 'fix', { status: 'failed' });
      else await markStep(fingerprint, 'fix', { status: 'no-change' });
    },
  });
  assert.deepEqual(calls, [[1, 'retry', false], [1, 'one', false], [2, 'retry', true]]);
  assert.equal(state.tirionRuns, 3);
  assert.equal(events.filter((event) => event.event === 'patrol-cap').length, 1);
  assert.ok(events.some((event) => event.event === 'cap-reached'));
  const waiting = events.filter((event) => event.event === 'queue-waiting');
  assert.equal(waiting.length, state.patrols);
  for (const { data } of waiting) {
    assert.equal(data.count, 2);
    assert.deepEqual(data.items.map((item) => item.fingerprint), ['two', 'three']);
  }
}));

test('patrol cap logs once when the last eligible fix spends the final slot', () => tempShift(async (_dir, events, common) => {
  await runShift({ ...common, shiftId: 'exact-cap', once: true, maxPerPatrol: 1, maxRuns: 1,
    scout: async () => [finding('last', 'sonar', null)], runOrResume: async () => {} });
  assert.equal(events.filter((event) => event.event === 'patrol-cap').length, 1);
}));

test('--once ignores the patrol default but honors an explicit --max-per-patrol', () => tempShift(async (_dir, events, common) => {
  const calls = [];
  const options = { ...common, scout: async () => ['a', 'b', 'c'].map((fp) => ({ ...finding(fp, 'sonar', null), file: 'app.js', ruleId: 'S1' })),
    runOrResume: async ({ fingerprint }) => calls.push(fingerprint) };
  assert.equal((await runShift({ ...options, ...parseShiftArgs(['--once', '--shift-id', 'uncapped-once']) })).tirionRuns, 3);
  assert.equal((await runShift({ ...options, ...parseShiftArgs(['--once', '--shift-id', 'capped-once', '--max-per-patrol', '1']) })).tirionRuns, 1);
  assert.deepEqual(calls, ['a', 'b', 'c', 'a']);
  assert.equal(events.filter((event) => event.event === 'patrol-cap').length, 1);
  assert.ok(!events.some((event) => event.event === 'cap-reached'));
  assert.deepEqual(events.filter((event) => event.event === 'queue-waiting').map(({ data }) => data), [
    { count: 0, items: [] },
    { count: 2, items: ['b', 'c'].map((fingerprint) => ({ fingerprint, file: 'app.js', ruleId: 'S1' })) },
  ]);
  await assert.rejects(runShift({ ...options, ...parseShiftArgs(['--once', '--max-per-patrol', 'NaN']) }), /non-negative integer/);
}));

test('a stopping patrol logs only runnable findings it did not reach', () => tempShift(async (dir, events, common) => {
  await setupFailedFinding(dir, 'gave-up', 2, false);
  process.env.LANTERN_STATE_DIR = join(dir, 'state');
  await upsertFinding({ fingerprint: 'done' });
  await markStep('done', 'gate', { status: 'opened' });
  await upsertFinding({ fingerprint: 'covered', status: 'covered' });
  await markStep('covered', 'gate', { status: 'covered' });
  const queue = ['first', 'done', 'covered', 'gave-up', 'last'].map((id) => finding(id, 'osv', id));
  const ran = [];
  await drainQueue(queue, { ...common, stateRoot: process.env.LANTERN_STATE_DIR, state: { tirionRuns: 0 }, maxPerPatrol: 10,
    stopping: () => ran.length > 0, setActive: () => {}, save: async () => {}, runOrResume: async ({ fingerprint }) => ran.push(fingerprint) });
  assert.deepEqual(ran, ['first']);
  assert.deepEqual(events.filter((event) => event.event === 'queue-waiting').map(({ data }) => data), [
    { count: 1, items: [{ fingerprint: 'last', package: 'last', ruleId: 'last' }] },
  ]);
}));

test('a later gate-only run can cover a finding held back by the cap', () => tempShift(async (dir, events, common) => {
  await upsertFinding({ fingerprint: 'gate-only' });
  await markStep('gate-only', 'fix', { status: 'fixed' });
  const queue = ['held', 'gate-only'].map((id) => finding(id, 'sonar', null));
  const ran = [];
  await drainQueue(queue, { ...common, stateRoot: dir, state: { tirionRuns: 0 }, maxPerPatrol: 0,
    stopping: () => false, setActive: () => {}, save: async () => {}, runOrResume: async ({ fingerprint }) => {
      ran.push(fingerprint);
      await upsertFinding({ fingerprint: 'held', status: 'covered' });
      await markStep('held', 'gate', { status: 'covered' });
    } });
  assert.deepEqual(ran, ['gate-only']);
  assert.deepEqual(events.find((event) => event.event === 'queue-waiting').data, { count: 0, items: [] });
}));

test('multiline patrol exceptions log only the first line', () => tempShift(async (_dir, events, common) => {
  let now = new Date('2026-12-20T20:00:00Z');
  await runShift({ ...common, shiftId: 'one-line', hours: 1, clock: () => now,
    scout: async () => [], exec: async (cmd) => { if (cmd === 'git') throw new Error('could not fetch\r\nextra detail'); },
    sleep: async () => { now = new Date('2026-12-20T21:00:00Z'); },
  });
  assert.equal(events.find((event) => event.event === 'patrol-error').data.message, 'could not fetch');
}));
