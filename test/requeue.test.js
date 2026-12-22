import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runShift } from '../src/shift.js';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/requeue.js', import.meta.url));
const first = 'a1b2c3d412345678';
const second = '1234567890abcdef';
const checkpoint = { phase: 'finished', completedNodeIds: ['input', 'fix', 'gate', 'record', 'final'] };

async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-requeue-'));
  const previous = process.env.LANTERN_STATE_DIR;
  process.env.LANTERN_STATE_DIR = dir;
  const cli = (...args) => exec(process.execPath, [script, ...args], { cwd: dir, timeout: 15_000 });
  const path = join(dir, 'ledger.json');
  const read = async () => JSON.parse(await readFile(path));
  try {
    await mkdir(join(dir, 'checkpoints'));
    const entry = (fingerprint, status) => ({ fingerprint, status, fixAttempts: 2, gateAttempts: 2, prUrl: '/pull/1', gatePrUrl: '/pull/1',
      steps: { triage: { done: true, result: { decision: 'auto-fix' } }, fix: { done: true }, gate: { done: true } } });
    await writeFile(path, JSON.stringify({ [first]: entry(first, 'pr-opened'), [second]: entry(second, 'covered') }));
    await writeFile(join(dir, 'checkpoints', `${first}.json`), JSON.stringify(checkpoint));
    await run({ dir, cli, path, read });
  } finally {
    if (previous === undefined) delete process.env.LANTERN_STATE_DIR;
    else process.env.LANTERN_STATE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const reason = ['--reason', 'Keep the runtime API compatible'];

test('requeue archives completed checkpoints and resets multiple findings once', () => fixture(async ({ dir, cli, read }) => {
  const { stdout } = await cli(...reason, first.slice(0, 8), second.toUpperCase());
  assert.deepEqual(stdout.trim().split('\n'), [`${first}: requeued`, `${second}: requeued`]);
  const ledger = await read();
  for (const entry of Object.values(ledger)) {
    assert.equal(entry.status, 'pending');
    assert.equal(entry.prUrl, null);
    assert.equal(entry.gatePrUrl, null);
    assert.equal(entry.fixAttempts, 0);
    assert.equal(entry.gateAttempts, 0);
    assert.deepEqual(entry.lastGateIssues, [{ rule: 'manual-requeue', message: reason[1] }]);
    assert.deepEqual(entry.steps.fix, { done: false });
    assert.deepEqual(entry.steps.gate, { done: false });
    assert.equal(entry.steps.triage.done, true);
  }
  const archive = join(dir, 'checkpoints', 'failed');
  const files = await readdir(archive);
  assert.equal(files.length, 1);
  assert.deepEqual(JSON.parse(await readFile(join(archive, files[0]))), checkpoint);
  await assert.rejects(readFile(join(dir, 'checkpoints', `${first}.json`)), { code: 'ENOENT' });
  assert.match((await cli(...reason, first, second)).stdout, /already requeued/);
  assert.deepEqual(await read(), ledger);
  assert.deepEqual(await readdir(archive), files);
}));

test('requeue rejects invalid, unknown and ambiguous fingerprints before changing any finding', () => fixture(async ({ cli, read, path }) => {
  const ledger = await read();
  ledger.a1b2c3d4abcdef00 = { fingerprint: 'a1b2c3d4abcdef00' };
  await writeFile(path, JSON.stringify(ledger));
  await assert.rejects(cli(...reason, second, 'eeeeeeee'), /Unknown fingerprint/);
  await assert.rejects(cli(...reason, second, 'a1b2c3d4'), /Ambiguous fingerprint/);
  await assert.rejects(cli(...reason, 'invalid'), /Expected an 8- or 16-character fingerprint/);
  await assert.rejects(cli(second), /Usage:/);
  assert.deepEqual(await read(), ledger);
}));

test('requeue refuses a live shift in the same state directory', () => fixture(async ({ dir, cli, read }) => {
  const before = await read();
  let checked = false;
  await runShift({ shiftId: 'held-lock', once: true, log: async () => {}, exec: async () => {}, clerk: async () => {},
    scout: async () => {
      const locks = await readdir(join(dir, 'locks'));
      assert.equal(locks.length, 1);
      assert.equal((await readFile(join(dir, 'locks', locks[0]), 'utf8')).trim(), String(process.pid));
      await assert.rejects(cli(...reason, first), /locked by an active shift/);
      checked = true;
      return [];
    }, triage: async () => [],
  });
  assert.ok(checked);
  assert.deepEqual(await read(), before);
  assert.deepEqual(await readdir(join(dir, 'locks')), []);
  // The offline demo test exercises stale PID recovery after SIGKILL. Both
  // commands use the same state lock, so requeue can now proceed as well.
  assert.match((await cli(...reason, first)).stdout, /requeued/);
}));
