import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, chmod, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { primeNpm } from '../src/agents/prime-npm.js';
import { gatekeep } from '../src/agents/gatekeeper.js';
import { runOrResume } from '../src/workflow.js';
import { execFileSync } from 'node:child_process';
import { fixFinding } from '../src/agents/fixer.js';
import { config } from '../src/config.js';
import { isStepDone, list, upsertFinding } from '../src/ledger.js';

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
  const arg = (flag) => runOptions.profile.args[runOptions.profile.args.indexOf(flag) + 1];
  assert.equal(arg('--timeout'), String(config.TIRION_TIMEOUT_SECONDS));
  assert.equal(arg('--build-provider-profile'), config.TIRION_PROVIDER_PROFILE);
  assert.equal(arg('--build-base-model'), config.TIRION_MODEL);
  assert.equal(arg('--reasoning-effort'), config.TIRION_REASONING_EFFORT);
  assert.match(runOptions.task, /Do not run the project's test suite or install dependencies/);
  assert.doesNotMatch(runOptions.task, /--offline|npm override/);
}));

test('config rejects the forbidden Tirion provider', () => {
  const moduleUrl = new URL('../src/config.js', import.meta.url);
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', `await import('${moduleUrl}')`], {
    env: { ...process.env, TIRION_PROVIDER_PROFILE: 'claude_code' }, stdio: 'pipe',
  }), /TIRION_PROVIDER_PROFILE=claude_code is forbidden/);
});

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

const dependency = { fingerprint: 'abcddcba00000000', tool: 'osv', package: 'child', version: '1.0.0', targetVersion: '1.2.3', ruleId: 'GHSA-child' };
const baseLock = '{"lockfileVersion":3,"packages":{"":{}}}\n';

async function dependencyFixture(repo) {
  await writeFile(join(repo, 'package.json'), '{"dependencies":{"child":"^1.0.0"},"devDependencies":{"child":"1.0.0"}}\n');
  await writeFile(join(repo, 'package-lock.json'), baseLock);
  git(repo, 'add', 'package.json', 'package-lock.json'); git(repo, 'commit', '-m', 'npm base');
  await upsertFinding(dependency);
}

function oldBranch(repo) {
  git(repo, 'switch', '-c', 'lantern/abcddcba');
  return writeFile(join(repo, 'package-lock.json'), 'old hand edit\n').then(() => {
    git(repo, 'commit', '-am', 'old pushed edit');
    const oldHead = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'switch', 'main');
    return oldHead;
  });
}

test('primes the exact direct and transitive changes outside the worktree, then removes temp files', async () => fixture(async ({ root, repo }) => {
  await dependencyFixture(repo);
  const tempRoot = await mkdtemp(join(tmpdir(), 'lantern-prime-test-'));
  try {
    for (const packageName of ['child', 'transitive']) {
      await primeNpm({ ...dependency, package: packageName }, { worktree: repo, tempRoot, exec: async (cmd, args, { cwd, timeout }) => {
        assert.equal(cmd, 'npm');
        assert.deepEqual(args, ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
        assert.equal(timeout, 180_000);
        assert.ok(cwd.startsWith(`${tempRoot}/`));
        const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
        assert.equal(manifest.overrides[packageName], packageName === 'child' ? '$child' : '1.2.3');
        assert.equal(manifest.dependencies.child, packageName === 'child' ? '1.2.3' : '^1.0.0');
        assert.equal(manifest.devDependencies.child, packageName === 'child' ? '1.2.3' : '1.0.0');
        assert.equal(await readFile(join(cwd, 'package-lock.json'), 'utf8'), baseLock);
        await writeFile(join(cwd, 'package-lock.json'), 'never copied back');
      } });
      assert.deepEqual(await readdir(tempRoot), []);
    }
    assert.equal(git(root, 'status', '--porcelain'), '?? state/');
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
}));

test('priming failure does not start Tirion or gate the stale commit and leaves history and worktree clean', async () => fixture(async ({ root, repo }) => {
  await dependencyFixture(repo);
  const oldHead = await oldBranch(repo);
  const worktreeRoot = join(root, 'test-worktrees');
  const tempRoot = await mkdtemp(join(tmpdir(), 'lantern-prime-failure-'));
  try {
    const events = [];
    const options = { repoDir: repo, baseBranch: 'main', worktreeRoot, runner: { run: async () => assert.fail('Tirion started') },
      prime: (item, { worktree }) => primeNpm(item, { worktree, tempRoot, exec: async () => { throw Object.assign(new Error('npm failed'), { stderr: 'npm ERR! unavailable' }); } }),
    };
    const workflow = {
      checkpointRoot: join(root, 'checkpoints'), worktreeRoot,
      fix: (item) => fixFinding(item, { ...options, log: async (event) => events.push(event) }),
      gate: async () => assert.fail('Gatekeeper ran after priming failure'),
    };
    const output = await runOrResume(dependency, workflow);
    assert.equal(output.status, 'succeeded');
    assert.equal(output.tirionStarted, false);
    assert.equal(events[0].data.status, 'failed');
    assert.match(events[0].data.stderr, /npm ERR! unavailable/);
    assert.equal((await list())[0].fixAttempts, 1);
    assert.equal((await runOrResume(dependency, workflow)).tirionStarted, false);
    assert.equal((await list())[0].fixAttempts, 2);
    assert.equal(events[1].data.status, 'gave-up');
    assert.equal((await runOrResume(dependency, workflow)).status, 'skipped');
    assert.deepEqual(await readdir(tempRoot), []);
    const worktree = join(worktreeRoot, 'abcddcba');
    assert.equal(git(worktree, 'status', '--porcelain'), '');
    assert.equal(git(worktree, 'rev-parse', 'HEAD'), oldHead);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
}));

test('the requeue reason reaches the next Tirion prompt', async () => fixture(async ({ root, repo }) => {
  const item = { fingerprint: 'fedcba9800000001', title: 'Rework', file: 'app.js' };
  await upsertFinding(item);
  const { resetForRequeue } = await import('../src/ledger.js');
  await resetForRequeue(item.fingerprint, 'The previous PR changed a public API');
  let task;
  const outcome = await fixFinding(item, { repoDir: repo, baseBranch: 'main', worktreeRoot: join(root, 'test-worktrees'),
    runner: { run: async (input) => { task = input.task; return { exitCode: 0 }; } } });
  assert.equal(outcome.status, 'no-change');
  assert.match(task, /manual-requeue: The previous PR changed a public API/);
}));

test('dependency retry starts from base manifests, gets gate feedback, and keeps a fast-forward history', async () => fixture(async ({ root, repo }) => {
  await dependencyFixture(repo);
  const oldHead = await oldBranch(repo);
  const worktreeRoot = join(root, 'test-worktrees');
  const options = { repoDir: repo, baseBranch: 'main', worktreeRoot, prime: async (_item, { worktree }) => {
    assert.equal(await readFile(join(worktree, 'package-lock.json'), 'utf8'), baseLock);
  } };
  const checkpointRoot = join(root, 'checkpoints');
  let fixes = 0;
  const workflow = { ...options, checkpointRoot,
    fix: (item) => fixFinding(item, { ...options, runner: { run: async ({ task, cwd }) => {
      fixes++;
      assert.match(task, /Package: child\nInstalled version\(s\): 1.0.0\nAdvisory: GHSA-child\nTarget version: 1.2.3/);
      assert.match(task, /npm install --package-lock-only --ignore-scripts --no-audit --no-fund --offline\n/);
      assert.match(task, /\$child/);
      assert.equal(await readFile(join(cwd, 'package-lock.json'), 'utf8'), baseLock);
      if (fixes === 2) assert.match(task, /Regenerate the lockfile with npm; missing integrity hashes: node_modules\/child/);
      await writeFile(join(cwd, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/child': { resolved: 'https://registry.npmjs.org/child/-/child-1.2.3.tgz' } } }));
      if (fixes === 2) {
        await writeFile(join(cwd, 'partial.tmp'), 'left behind by Tirion');
        return { exitCode: 1, stderr: 'Tirion failed' };
      }
      return { exitCode: 0 };
    } } }),
    gate: (item, gateOptions) => gatekeep(item, { ...gateOptions, exec: async (cmd, args, { cwd }) => {
      assert.equal(cmd, 'git');
      assert.ok(['diff', 'merge-base', 'show'].includes(args[0]));
      return { code: 0, stdout: git(cwd, ...args) };
    } }),
  };
  assert.equal((await runOrResume(dependency, workflow)).status, 'succeeded');
  const worktree = join(worktreeRoot, 'abcddcba');
  const first = git(worktree, 'rev-parse', 'HEAD');
  assert.equal(git(worktree, 'rev-parse', 'HEAD^'), oldHead);
  assert.equal((await list())[0].lastGateStatus, 'gate-failed');
  assert.equal((await runOrResume(dependency, workflow)).status, 'succeeded');
  assert.equal(fixes, 2);
  assert.equal(git(worktree, 'rev-parse', 'HEAD'), first);
  assert.equal(git(worktree, 'status', '--porcelain'), '');
}));
