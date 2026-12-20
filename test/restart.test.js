import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOrResume } from '../src/workflow.js';
import { upsertFinding } from '../src/ledger.js';

const fixture = new URL('./fixtures/restart-child.mjs', import.meta.url);

// Keep workflow integration coverage isolated from the developer's ledger.
const ledgerRoot = await mkdtemp(join(tmpdir(), 'lantern-restart-ledger-'));
process.env.LANTERN_STATE_DIR = ledgerRoot;

test('workflow resumes after a killed fix without repeating completed steps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lantern-restart-'));
  const checkpointRoot = join(root, 'checkpoints');
  const callsPath = join(root, 'calls');
  const finding = { fingerprint: 'restart-1234567890', title: 'restart test' };
  await mkdir(checkpointRoot, { recursive: true });
  const child = spawn(process.execPath, [fixture.pathname, JSON.stringify({ finding, checkpointRoot, callsPath })], { stdio: 'ignore' });
  try {
    let callsContent;
    for (let i = 0; i < 800; i++) {
      try { callsContent = await readFile(callsPath, 'utf8'); } catch {}
      if (callsContent?.includes('fix')) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(callsContent?.includes('fix'), 'child process did not write the fix call within 20 seconds');
    assert.match(callsContent, /fix/);
    child.kill('SIGKILL');
    if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => child.once('exit', resolve));
    const calls = [];
    const result = await runOrResume(finding, {
      checkpointRoot,
      fix: async () => { calls.push('fix'); return { status: 'fixed', worktree: root }; },
      gate: async () => { calls.push('gate'); return { status: 'opened', url: 'https://example.test/pr/1' }; },
    });
    assert.deepEqual(calls, ['fix', 'gate']);
    const checkpoint = JSON.parse(await readFile(join(checkpointRoot, `${finding.fingerprint}.json`), 'utf8'));
    assert.deepEqual(checkpoint.completedNodeIds, ['input', 'fix', 'gate', 'record', 'final']);
    assert.equal(result.status, 'succeeded');
    const skipped = await runOrResume(finding, { checkpointRoot });
    assert.equal(skipped.status, 'skipped');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});

test('no-change and gave-up fixes finish without running the gate', async () => {
  for (const status of ['no-change', 'gave-up']) {
    const root = await mkdtemp(join(tmpdir(), 'lantern-terminal-fix-'));
    const finding = { fingerprint: `terminal-${status}`, title: 'terminal fix test' };
    let gates = 0;
    try {
      const result = await runOrResume(finding, {
        checkpointRoot: join(root, 'checkpoints'),
        fix: async () => ({ status }),
        gate: async () => { gates++; return { status: 'opened' }; },
      });
      assert.equal(result.status, 'succeeded');
      assert.equal(gates, 0);
      const entry = (await import('../src/ledger.js')).list;
      const saved = (await entry()).find((item) => item.fingerprint === finding.fingerprint);
      assert.equal(saved.status, status);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('finished pending checkpoints restart rather than skipping', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lantern-pending-'));
  const finding = { fingerprint: 'pending-restart-123', title: 'pending test' };
  await upsertFinding(finding);
  let fixes = 0;
  try {
    const options = {
      checkpointRoot: join(root, 'checkpoints'),
      fix: async () => { fixes++; return { status: 'fixed', worktree: root }; },
      gate: async () => ({ status: 'retry-later' }),
    };
    assert.equal((await runOrResume(finding, options)).status, 'succeeded');
    assert.equal((await runOrResume(finding, options)).status, 'succeeded');
    assert.equal(fixes, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('workflow resumes after a kill during gate with the fixer worktree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lantern-restart-gate-'));
  const checkpointRoot = join(root, 'checkpoints');
  const callsPath = join(root, 'calls');
  const finding = { fingerprint: 'gate-restart-123456', title: 'restart gate test' };
  await upsertFinding(finding);
  const child = spawn(process.execPath, [fixture.pathname, JSON.stringify({ finding, checkpointRoot, callsPath, stopAt: 'gate' })], { stdio: 'ignore' });
  try {
    let callsContent;
    for (let i = 0; i < 800; i++) {
      try { callsContent = await readFile(callsPath, 'utf8'); } catch {}
      if (callsContent?.includes('gate')) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(callsContent?.includes('gate'), 'child process did not write the gate call within 20 seconds');
    assert.match(callsContent, /gate/);
    child.kill('SIGKILL');
    if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => child.once('exit', resolve));
    const result = await runOrResume(finding, {
      checkpointRoot,
      worktreeRoot: join(root, 'worktrees'),
      gate: async (_finding, options) => {
        assert.equal(options.worktree, join(root, 'worktrees', 'gate-res'));
        return { status: 'opened', url: 'https://example.test/pr/2' };
      },
    });
    assert.equal(result.status, 'succeeded');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});
