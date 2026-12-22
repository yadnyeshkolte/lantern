import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox } from '@future-agi/omega-core';
import { config } from '../config.js';
import { isStepDone, list, markStep, upsertFinding } from '../ledger.js';
import { commandError, npmFiles } from './npm-files.js';
import { lockInstall, primeNpm } from './prime-npm.js';

const execFileAsync = promisify(execFile);

export async function fixFinding(finding, { repoDir, baseBranch, command = 'tirion', log = async () => {}, worktreeRoot = fileURLToPath(new URL('../../state/worktrees/', import.meta.url)), runner = new CommandSubagentRunner(), prime = primeNpm } = {}) {
  const fp = finding.fingerprint;
  if (!fp) throw new Error('Finding must have a fingerprint');
  if (await isStepDone(fp, 'fix')) return { status: 'skipped', fingerprint: fp };

  const worktree = worktreeFor(fp, worktreeRoot);
  await ensureWorktree(repoDir, baseBranch, `lantern/${fp.slice(0, 8)}`, worktree);
  const saved = (await list()).find((entry) => entry.fingerprint === fp);
  const dependency = finding.tool === 'osv';
  if (dependency) {
    const failure = await prepareDependency(finding, { worktree, baseBranch, prime });
    if (failure) {
      await upsertFinding({ ...finding, lastFixError: failure.stderr });
      await log({ event: 'fix', fingerprint: fp, data: failure });
      return { fingerprint: fp, worktree, ...failure };
    }
  }

  const task = buildTask(finding, saved?.lastGateIssues);
  const result = await runTirion({ runner, command, task, worktree });
  if (dependency) await checkDependencyEdits(worktree, result);
  let outcome = await finishWorktree(finding, { result, worktree, baseBranch });
  if (['fixed', 'no-change'].includes(outcome.status)) {
    await markStep(fp, 'fix', outcome);
    await upsertFinding({ ...finding, lastGateStatus: null });
  } else outcome = await recordFixFailure(finding, outcome);
  await log({ event: 'fix', fingerprint: fp, data: outcome });
  return { fingerprint: fp, worktree, ...outcome };
}

async function ensureWorktree(repoDir, baseBranch, branch, worktree) {
  const existing = await git(repoDir, ['worktree', 'list', '--porcelain']);
  if (!existing.includes(`worktree ${worktree}\n`)) {
    const branchExists = await git(repoDir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
    const remoteExists = !branchExists && await git(repoDir, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).then(() => true, () => false);
    await git(repoDir, branchExists
      ? ['worktree', 'add', worktree, branch]
      : remoteExists
        ? ['worktree', 'add', '-b', branch, worktree, `origin/${branch}`]
        : ['worktree', 'add', '-b', branch, worktree, baseBranch]);
  } else {
    const branches = await git(repoDir, ['-C', worktree, 'branch', '--show-current']);
    if (branches.trim() !== branch) throw new Error(`Worktree ${worktree} is not on ${branch}`);
  }

}

async function changedFiles(worktree) {
  const tracked = await git(worktree, ['diff', '--name-only', '--no-renames', '-z', 'HEAD']);
  const untracked = await git(worktree, ['ls-files', '--others', '--exclude-standard', '-z']);
  return { paths: (tracked + untracked).split('\0').filter(Boolean), untracked: untracked.split('\0').filter(Boolean) };
}

async function prepareDependency(finding, { worktree, baseBranch, prime }) {
  try {
    if ((await changedFiles(worktree)).paths.some((path) => !npmFiles.includes(path))) {
      throw new Error('Unrelated changes in the dependency worktree');
    }
    await git(worktree, ['restore', `--source=${baseBranch}`, '--staged', '--worktree', '--', ...npmFiles]);
    try { await prime(finding, { worktree }); }
    catch (error) {
      await git(worktree, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...npmFiles]);
      throw error;
    }
  } catch (error) {
    return { status: 'failed', stderr: `npm cache priming failed: ${commandError(error)}`, tirionStarted: false };
  }
  return null;
}

async function checkDependencyEdits(worktree, result) {
  const { paths, untracked } = await changedFiles(worktree);
  const unexpected = paths.filter((path) => !npmFiles.includes(path));
  if (result.exitCode === 0 && unexpected.length) {
    result.exitCode = 1;
    result.stderr = `Unexpected dependency fix edits: ${unexpected.join(', ')}`;
  }
  if (result.exitCode !== 0) {
    await git(worktree, ['restore', '--source=HEAD', '--staged', '--worktree', '--', '.']);
    await Promise.all(untracked.map((path) => rm(resolve(worktree, path), { force: true })));
  }
}

function buildTask(finding, issues) {
  const feedback = issues?.length
    ? `\nGate issues to resolve:\n${issues.map(({ rule, message, component, line }) => `- ${rule}: ${message} (${component ?? 'unknown'}:${line ?? 'unknown'})`).join('\n')}`
    : '';
  if (finding.tool === 'osv') {
    return `Fix this npm dependency finding without network access. Do not run tests or commit; Lantern verifies and commits the change. Change only package.json and package-lock.json.\nPackage: ${finding.package}\nInstalled version(s): ${(finding.installedVersions ?? [finding.version]).join(', ')}\nAdvisory: ${finding.ruleId}\nTarget version: ${finding.targetVersion}\nIf direct, bump the package to the exact target in dependencies and/or devDependencies wherever already declared, and set its npm override to "$${finding.package}" so nested copies move too. If transitive, set its npm override to "${finding.targetVersion}".\nThen run exactly: npm ${[...lockInstall, '--offline'].join(' ')}\nNever edit package-lock.json by hand or remove integrity hashes. If the offline command fails, report the error; do not try to access the network.${feedback}`;
  }
  return `Fix this security finding with the smallest safe change. Do not run the project's test suite or install dependencies; the Gatekeeper and SonarQube verify the change. Check changed JavaScript files with node --check <file>. Keep the fix to the named file unless it truly needs an import elsewhere; do not format or make unrelated edits.\nFinding: ${finding.title ?? finding.ruleId}\nFile: ${finding.file ?? 'unknown'}\nLine: ${finding.line ?? finding.normalizedLine ?? 'unknown'}\nRule: ${finding.ruleId ?? 'unknown'}${feedback}`;
}

async function runTirion({ runner, command, task, worktree }) {
  const profile = createShellSubagentProfile({
    command,
    args: ['--prompt', task, '--cd', worktree, '--format', 'result-json', '--timeout', String(config.TIRION_TIMEOUT_SECONDS), '--prompt-permission-mode', 'fail-on-ask',
      '--build-provider-profile', config.TIRION_PROVIDER_PROFILE, '--build-base-model', config.TIRION_MODEL, '--reasoning-effort', config.TIRION_REASONING_EFFORT],
  });
  try {
    return { ...await runner.run({ profile, task, sandbox: new LocalSandbox({ root: worktree }), cwd: worktree, timeoutMs: config.TIRION_TIMEOUT_SECONDS * 1000 + 30_000 }) };
  } catch (error) {
    return { exitCode: 1, stderr: commandError(error) };
  }
}

async function finishWorktree(finding, { result, worktree, baseBranch }) {
  if (result.exitCode === 75) return { status: 'retry-later', exitCode: 75 };
  if (result.exitCode !== 0) return { status: 'failed', exitCode: result.exitCode, stderr: tail(result.stderr) };
  if ((await git(worktree, ['status', '--porcelain'])).trim()) {
    await git(worktree, ['add', '-A']);
    await git(worktree, ['commit', '-m', `fix(security): ${finding.title ?? finding.ruleId} [lantern ${finding.fingerprint.slice(0, 8)}]`]);
  }
  const changed = (await git(worktree, ['diff', '--name-only', `${baseBranch}...HEAD`])).trim();
  return changed ? { status: 'fixed', commit: (await git(worktree, ['rev-parse', 'HEAD'])).trim() }
    : { status: 'no-change', exitCode: 0 };
}

async function recordFixFailure(finding, outcome) {
  const current = await upsertFinding(finding);
  const fixAttempts = (current.fixAttempts ?? 0) + 1;
  const lastFixError = outcome.status === 'failed' ? outcome.stderr : `Tirion exited ${outcome.exitCode}`;
  await upsertFinding({ ...finding, fixAttempts, lastFixError });
  if (fixAttempts < 2) return outcome;
  const gaveUp = { ...outcome, status: 'gave-up', fixAttempts };
  await markStep(finding.fingerprint, 'fix', gaveUp);
  return gaveUp;
}

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], { maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

function tail(value = '') {
  return String(value).trim().split('\n').slice(-20).join('\n');
}

export function worktreeFor(fp, worktreeRoot = fileURLToPath(new URL('../../state/worktrees/', import.meta.url))) {
  return resolve(worktreeRoot, fp.slice(0, 8));
}

export default fixFinding;
