import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runShift } from '../src/shift.js';

const finding = (fingerprint, tool, pkg, severity = 'MAJOR') => ({ fingerprint, tool, package: pkg, severity });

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
    assert.match(events.find((event) => event.event === 'patrol-error').data.message, /^Patrol workflow step 'findings' did not run/);
    assert.deepEqual(fixed, ['retry-fp']);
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
