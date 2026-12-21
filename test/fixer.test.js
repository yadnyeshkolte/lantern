import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fixFinding } from '../src/agents/fixer.js';
import { config } from '../src/config.js';
import { isStepDone, upsertFinding } from '../src/ledger.js';

const originalDirectory = process.cwd();
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'lantern-fixer-'));
  try {
    process.chdir(root);
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(root, 'init', '-b', 'main');
    git(root, 'config', 'user.name', 'Test');
    git(root, 'config', 'user.email', 'test@example.com');
    await writeFile(join(root, 'app.js'), 'const value = 1;\n');
    git(root, 'add', '.'); git(root, 'commit', '-m', 'initial');
    await run({ root, repo: root });
  } finally {
    process.chdir(originalDirectory);
    await rm(root, { recursive: true, force: true });
  }
}

async function fakeCli(root, exitCode) {
  const script = join(root, 'fake-tirion');
  await writeFile(script, `#!/bin/sh\nif [ '${exitCode}' = 0 ]; then echo '// fixed' >> app.js; fi\nexit ${exitCode}\n`);
  await chmod(script, 0o755);
  return script;
}

test('fixer creates a Lantern worktree, commits changes, and skips recorded fixes', async () => fixture(async ({ root, repo }) => {
  const finding = { fingerprint: '12345678abcdef00', title: 'Safe fix', ruleId: 'R1', file: 'app.js', line: 1 };
  await upsertFinding(finding);
  const worktreeRoot = join(root, 'lantern-state', 'worktrees');
  const fixed = await fixFinding(finding, { repoDir: repo, baseBranch: 'main', command: await fakeCli(root, 0), worktreeRoot });
  assert.equal(fixed.status, 'fixed');
  const worktree = join(worktreeRoot, '12345678');
  assert.equal(git(worktree, 'branch', '--show-current'), 'lantern/12345678');
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').includes(join(repo, 'state/worktrees/12345678')), false);
  assert.match(git(worktree, 'log', '-1', '--format=%s'), /fix\(security\): Safe fix \[lantern 12345678\]/);
  assert.equal(await isStepDone(finding.fingerprint, 'fix'), true);
  assert.equal((await fixFinding(finding, { repoDir: repo, baseBranch: 'main', command: '/missing', worktreeRoot })).status, 'skipped');
}));

test('fixer gives the subagent the configured timeout plus grace and passes it to Tirion', async () => fixture(async ({ root, repo }) => {
  const finding = { fingerprint: 'timeout1234567890', title: 'Timeout', ruleId: 'R0', file: 'app.js' };
  await upsertFinding(finding);
  let runOptions;
  const runner = { run: async (options) => { runOptions = options; return { exitCode: 1, stderr: 'failure' }; } };
  await fixFinding(finding, { repoDir: repo, baseBranch: 'main', worktreeRoot: join(root, 'lantern-state', 'worktrees'), runner });
  assert.equal(runOptions.timeoutMs, config.TIRION_TIMEOUT_SECONDS * 1000 + 30_000);
  assert.equal(runOptions.profile.args[runOptions.profile.args.indexOf('--timeout') + 1], String(config.TIRION_TIMEOUT_SECONDS));
}));

test('fixer continues a previously pushed remote branch when the local branch is absent', async () => fixture(async ({ root, repo }) => {
  const fingerprint = '87654321abcdef00';
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'update-ref', 'refs/remotes/origin/lantern/87654321', base);
  const finding = { fingerprint, title: 'Continue fix', ruleId: 'R8', file: 'app.js' };
  await upsertFinding(finding);
  const worktreeRoot = join(root, 'lantern-state', 'worktrees');
  const result = await fixFinding(finding, { repoDir: repo, baseBranch: 'main', command: await fakeCli(root, 0), worktreeRoot });
  assert.equal(git(result.worktree, 'branch', '--show-current'), 'lantern/87654321');
  assert.equal(git(result.worktree, 'rev-parse', 'HEAD^'), git(repo, 'rev-parse', 'refs/remotes/origin/lantern/87654321'));
}));

test('fixer retries transient outcomes, then records gave-up after two attempts', async () => fixture(async ({ root, repo }) => {
  const retry = { fingerprint: 'aaaaaaaa12345678', title: 'Retry', ruleId: 'R2', file: 'app.js' };
  await upsertFinding(retry);
  const worktreeRoot = join(root, 'lantern-state', 'worktrees');
  assert.equal((await fixFinding(retry, { repoDir: repo, baseBranch: 'main', command: await fakeCli(root, 75), worktreeRoot })).status, 'retry-later');
  assert.equal(await isStepDone(retry.fingerprint, 'fix'), false);
  assert.equal((await fixFinding(retry, { repoDir: repo, baseBranch: 'main', command: await fakeCli(root, 75), worktreeRoot })).status, 'gave-up');
  assert.equal(await isStepDone(retry.fingerprint, 'fix'), true);
  const failure = { fingerprint: 'bbbbbbbb12345678', title: 'Fail', ruleId: 'R3', file: 'app.js' };
  await upsertFinding(failure);
  const result = await fixFinding(failure, { repoDir: repo, baseBranch: 'main', command: await fakeCli(root, 1), worktreeRoot });
  assert.equal(result.status, 'failed');
  assert.equal(typeof result.stderr, 'string');
  assert.equal(await isStepDone(failure.fingerprint, 'fix'), false);
  const gaveUp = await fixFinding(failure, { repoDir: repo, baseBranch: 'main', command: await fakeCli(root, 1), worktreeRoot });
  assert.equal(gaveUp.status, 'gave-up');
  assert.equal(await isStepDone(failure.fingerprint, 'fix'), true);
}));
