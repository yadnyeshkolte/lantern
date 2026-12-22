import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runShift } from '../src/shift.js';

const finding = (fingerprint, tool, pkg, severity = 'MAJOR') => ({ fingerprint, tool, package: pkg, severity });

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
