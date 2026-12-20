import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox } from '@future-agi/omega-core';
import { isStepDone, markStep } from '../ledger.js';

const execFileAsync = promisify(execFile);

export async function fixFinding(finding, { repoDir, baseBranch, command = 'tirion', log = async () => {} } = {}) {
  const fp = finding.fingerprint;
  if (!fp) throw new Error('Finding must have a fingerprint');
  if (await isStepDone(fp, 'fix')) return { status: 'skipped', fingerprint: fp };

  const fp8 = fp.slice(0, 8);
  const branch = `lantern/${fp8}`;
  const worktree = resolve(repoDir, 'state', 'worktrees', fp8);
  const existing = await git(repoDir, ['worktree', 'list', '--porcelain']);
  if (!existing.includes(`worktree ${worktree}\n`)) {
    const branchExists = await git(repoDir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
    await git(repoDir, branchExists
      ? ['worktree', 'add', worktree, branch]
      : ['worktree', 'add', '-b', branch, worktree, baseBranch]);
  } else {
    const branches = await git(repoDir, ['-C', worktree, 'branch', '--show-current']);
    if (branches.trim() !== branch) throw new Error(`Worktree ${worktree} is not on ${branch}`);
  }

  const task = `Fix this security finding with the smallest safe change. Do not make unrelated changes. Run tests if the repository has them.\nFinding: ${finding.title ?? finding.ruleId}\nFile: ${finding.file ?? 'unknown'}\nLine: ${finding.line ?? finding.normalizedLine ?? 'unknown'}\nRule: ${finding.ruleId ?? 'unknown'}`;
  const profile = createShellSubagentProfile({
    command,
    args: ['--prompt', task, '--cd', worktree, '--format', 'result-json', '--timeout', '900', '--prompt-permission-mode', 'fail-on-ask', '--build-provider-profile', 'openai_codex', '--build-base-model', 'gpt-6-luna'],
  });
  const result = await new CommandSubagentRunner().run({ profile, task, sandbox: new LocalSandbox({ root: worktree }), cwd: worktree });
  let outcome;
  if (result.exitCode === 75) outcome = { status: 'retry-later', exitCode: 75 };
  else if (result.exitCode !== 0) outcome = { status: 'failed', exitCode: result.exitCode, stderr: tail(result.stderr) };
  else {
    const status = await git(worktree, ['status', '--porcelain']);
    if (!status.trim()) outcome = { status: 'no-change', exitCode: 0 };
    else {
      await git(worktree, ['add', '-A']);
      await git(worktree, ['commit', '-m', `fix(security): ${finding.title ?? finding.ruleId} [lantern ${fp8}]`]);
      outcome = { status: 'fixed', commit: (await git(worktree, ['rev-parse', 'HEAD'])).trim() };
    }
  }
  await markStep(fp, 'fix', outcome);
  await log({ event: 'fix', fingerprint: fp, data: outcome });
  return { fingerprint: fp, ...outcome };
}

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], { maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

function tail(value = '') {
  return String(value).trim().split('\n').slice(-20).join('\n');
}

export default fixFinding;
