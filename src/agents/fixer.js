import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox } from '@future-agi/omega-core';
import { config } from '../config.js';
import { isStepDone, list, markStep, upsertFinding } from '../ledger.js';

const execFileAsync = promisify(execFile);

export async function fixFinding(finding, { repoDir, baseBranch, command = 'tirion', log = async () => {}, worktreeRoot = fileURLToPath(new URL('../../state/worktrees/', import.meta.url)), runner = new CommandSubagentRunner() } = {}) {
  const fp = finding.fingerprint;
  if (!fp) throw new Error('Finding must have a fingerprint');
  if (await isStepDone(fp, 'fix')) return { status: 'skipped', fingerprint: fp };

  const fp8 = fp.slice(0, 8);
  const branch = `lantern/${fp8}`;
  const worktree = worktreeFor(fp, worktreeRoot);
  const savedFinding = (await list()).find((entry) => entry.fingerprint === fp) ?? {};
  finding = { ...finding, gateAttempts: savedFinding.gateAttempts, lastGateIssues: savedFinding.lastGateIssues };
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

  const sonarIssues = Array.isArray(finding.lastGateIssues) && finding.lastGateIssues.length
    ? `\nSonarQube gate issues to resolve:\n${finding.lastGateIssues.map((issue) => `- ${issue.rule}: ${issue.message} (${issue.component ?? 'unknown'}:${issue.line ?? 'unknown'})`).join('\n')}`
    : '';
  const task = `Fix this security finding with the smallest safe change. Do not run the project's test suite or install dependencies; the Gatekeeper and SonarQube verify the change. Check changed JavaScript files with node --check <file>. Keep the fix to the named file unless it truly needs an import elsewhere; do not format or make unrelated edits.\nFinding: ${finding.title ?? finding.ruleId}\nFile: ${finding.file ?? 'unknown'}\nLine: ${finding.line ?? finding.normalizedLine ?? 'unknown'}\nRule: ${finding.ruleId ?? 'unknown'}${sonarIssues}`;
  const profile = createShellSubagentProfile({
    command,
    args: ['--prompt', task, '--cd', worktree, '--format', 'result-json', '--timeout', String(config.TIRION_TIMEOUT_SECONDS), '--prompt-permission-mode', 'fail-on-ask', '--build-provider-profile', 'openai_codex', '--build-base-model', 'gpt-6-luna'],
  });
  const result = await runner.run({ profile, task, sandbox: new LocalSandbox({ root: worktree }), cwd: worktree, timeoutMs: config.TIRION_TIMEOUT_SECONDS * 1000 + 30_000 });
  let outcome;
  if (result.exitCode === 75) outcome = { status: 'retry-later', exitCode: 75 };
  else if (result.exitCode !== 0) outcome = { status: 'failed', exitCode: result.exitCode, stderr: tail(result.stderr) };
  else {
    const status = await git(worktree, ['status', '--porcelain']);
    if (status.trim()) {
      await git(worktree, ['add', '-A']);
      await git(worktree, ['commit', '-m', `fix(security): ${finding.title ?? finding.ruleId} [lantern ${fp8}]`]);
    }
    const changed = await git(worktree, ['diff', '--quiet', `${baseBranch}...HEAD`]).then(() => false, () => true);
    outcome = changed
      ? { status: 'fixed', commit: (await git(worktree, ['rev-parse', 'HEAD'])).trim() }
      : { status: 'no-change', exitCode: 0 };
  }
  if (outcome.status === 'fixed' || outcome.status === 'no-change') await markStep(fp, 'fix', outcome);
  else {
    const current = await upsertFinding(finding);
    const fixAttempts = (current.fixAttempts ?? 0) + 1;
    const lastFixError = outcome.status === 'failed' ? outcome.stderr : `Tirion exited ${outcome.exitCode}`;
    await upsertFinding({ ...finding, fixAttempts, lastFixError });
    if (fixAttempts >= 2) {
      outcome = { ...outcome, status: 'gave-up', fixAttempts };
      await markStep(fp, 'fix', outcome);
    }
  }
  await log({ event: 'fix', fingerprint: fp, data: outcome });
  return { fingerprint: fp, worktree, ...outcome };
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
