import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOrResume } from '../src/workflow.js';

const fixture = new URL('./fixtures/restart-child.mjs', import.meta.url);

test('workflow resumes after a killed fix without repeating completed steps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lantern-restart-'));
  const checkpointRoot = join(root, 'checkpoints');
  const callsPath = join(root, 'calls');
  const finding = { fingerprint: 'restart-1234567890', title: 'restart test' };
  await mkdir(checkpointRoot, { recursive: true });
  const child = spawn(process.execPath, [fixture.pathname, JSON.stringify({ finding, checkpointRoot, callsPath })], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 200; i++) {
      try { if ((await readFile(callsPath, 'utf8')).includes('fix')) break; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.match(await readFile(callsPath, 'utf8'), /fix/);
    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));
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
