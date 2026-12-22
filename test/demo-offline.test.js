import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/demo-plug-offline.mjs', import.meta.url));

async function withDemo(run) {
  const tmp = await mkdtemp(join(tmpdir(), 'lantern-demo-test-'));
  const demo = (...args) => exec(process.execPath, [script, ...args], {
    env: { ...process.env, TMPDIR: tmp }, timeout: 20_000,
  });
  try {
    await run(demo);
    assert.deepEqual(await readdir(tmp), [], 'the demo should clean up its temp directory');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

test('offline demo SIGKILLs a shift and resumes without repeating finished work', async () => {
  await withDemo(async (demo) => {
    const { stdout } = await demo(); // execFile rejects unless the exit code is 0
    assert.match(stdout.split('\n')[0], /scanners, Tirion, GitHub and the SonarQube gate are FAKED/);
    assert.match(stdout, /On disk after SIGKILL/);
    assert.match(stdout, /skip fp=finding-1 \(done\)/);
    assert.match(stdout, /resume fp=finding-2 at step=fix/);
    assert.match(stdout, /run fp=finding-3/);
    assert.match(stdout, /finding-1\s+1\s+1\nfinding-2\s+2\s+1\nfinding-3\s+1\s+1\n/);
    assert.match(stdout, /  PASS$/m);
  });
});

test('offline demo fails when the restarted shift repeats completed side effects', async () => {
  await withDemo(async (demo) => {
    await assert.rejects(demo('--repeat-finished'), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /finding-1\s+2\s+2\n/);
      assert.match(error.stdout, /FAIL: finding-1 fix ran 2 times \(expected 1\); finding-1 gate ran 2 times \(expected 1\)/);
      assert.doesNotMatch(error.stdout, /  PASS$/m);
      return true;
    });
  });
});
