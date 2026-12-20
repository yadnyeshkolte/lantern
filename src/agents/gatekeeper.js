import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config as defaultConfig } from '../config.js';
import { isStepDone, list as listFindings, markStep, upsertFinding } from '../ledger.js';

const execFileAsync = promisify(execFile);
const defaultExec = async (cmd, args, { cwd } = {}) => {
  try {
    const result = await execFileAsync(cmd, args, { cwd, maxBuffer: 4 * 1024 * 1024 });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    return { stdout: error.stdout ?? '', stderr: error.stderr ?? error.message, code: error.code ?? 1 };
  }
};

export async function gatekeep(finding, {
  worktree, baseBranch, log = async () => {}, exec = defaultExec,
  fetch: fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  config = defaultConfig,
} = {}) {
  const fp = finding.fingerprint;
  if (!fp || !worktree || !baseBranch) throw new Error('Finding fingerprint, worktree, and baseBranch are required');
  if (await isStepDone(fp, 'gate')) return { status: 'skipped', fingerprint: fp };
  const fp8 = fp.slice(0, 8);
  const branch = `lantern/${fp8}`;
  const run = async (cmd, args) => {
    const result = await exec(cmd, args, { cwd: worktree });
    if (result.code !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
    return result.stdout ?? '';
  };

  const targetTestCommand = config.TARGET_TEST_COMMAND;
  if (targetTestCommand) {
    const testResult = await exec('sh', ['-lc', targetTestCommand], { cwd: worktree });
    if (testResult.code !== 0) return await recordFailure(finding, 'tests-failed', `Target tests failed: ${testResult.stderr || testResult.stdout}`, [], null, log);
  } else {
    const changed = await run('git', ['diff', '--name-only', `${baseBranch}...HEAD`]);
    for (const file of changed.split('\n').filter((path) => path.endsWith('.js'))) {
      const check = await exec('node', ['--check', file], { cwd: worktree });
      if (check.code !== 0) return await recordFailure(finding, 'tests-failed', `node --check ${file} failed: ${check.stderr || check.stdout}`, [], null, log);
    }
  }

  const origin = (await run('git', ['remote', 'get-url', 'origin'])).trim();
  const expectedOrigin = `https://github.com/${config.TARGET_REPO}`;
  if (!branch.startsWith('lantern/') || branch === config.TARGET_BRANCH || !new RegExp(`^${escapeRegex(expectedOrigin)}(?:\\.git)?$`).test(origin)) {
    throw new Error(`Refusing push: unsafe branch or origin (${branch}, ${origin})`);
  }
  await run('git', ['push', 'origin', branch]);
  const listed = await run('gh', ['pr', 'list', '--repo', config.TARGET_REPO, '--head', branch, '--state', 'open', '--json', 'number,url,isDraft']);
  let prs;
  try { prs = JSON.parse(listed); } catch { throw new Error('gh pr list returned invalid JSON'); }
  let pr = prs[0];
  if (!pr) {
    const subject = (await run('git', ['log', '-1', '--format=%s'])).trim();
    const body = prBody(finding, config.SONAR_TARGET_PROJECT_KEY);
    const output = await run('gh', ['pr', 'create', '--repo', config.TARGET_REPO, '--base', config.TARGET_BRANCH, '--head', branch, '--draft', '--title', subject, '--body', body]);
    pr = { url: output.trim().split('\n').at(-1) };
    const number = pr.url.match(/\/pull\/(\d+)/)?.[1];
    if (!number) throw new Error(`Could not determine PR number from gh output: ${output}`);
    pr.number = Number(number);
    await run('gh', ['pr', 'edit', String(pr.number), '--repo', config.TARGET_REPO, '--body', prBody(finding, config.SONAR_TARGET_PROJECT_KEY, pr.number)]);
  }

  const started = Date.now();
  let status;
  while (Date.now() - started < 20 * 60 * 1000) {
    const url = new URL(`${config.SONAR_HOST_URL.replace(/\/$/, '')}/api/qualitygates/project_status`);
    url.searchParams.set('projectKey', config.SONAR_TARGET_PROJECT_KEY);
    url.searchParams.set('pullRequest', String(pr.number));
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${config.SONAR_TOKEN}` } });
    if (response.status !== 404 && response.ok) {
      const data = await response.json();
      status = data?.projectStatus?.status;
      if (status === 'OK') {
        if (pr.isDraft !== false) await run('gh', ['pr', 'ready', String(pr.number), '--repo', config.TARGET_REPO]);
        const outcome = { status: 'opened', url: pr.url, number: pr.number };
        await markStep(fp, 'gate', outcome);
        const changed = await run('git', ['diff', '-U0', `${baseBranch}...HEAD`]);
        for (const covered of await listFindings()) {
          if (covered.fingerprint === fp || covered.file !== finding.file || await isStepDone(covered.fingerprint, 'gate')) continue;
          if (!changedRanges(changed).some((range) => range.file === covered.file && coveredLine(covered.line ?? covered.normalizedLine, range))) continue;
          const coveredOutcome = { status: 'covered', coveredBy: fp, url: pr.url };
          await upsertFinding({ ...covered, status: 'covered', prUrl: pr.url });
          await markStep(covered.fingerprint, 'gate', coveredOutcome);
          await log({ event: 'covered', fingerprint: covered.fingerprint, data: { message: `covered fp=${covered.fingerprint} by=${fp}` } });
        }
        await log({ event: 'gate', fingerprint: fp, data: outcome });
        return { fingerprint: fp, ...outcome };
      }
      if (status === 'ERROR') {
        const issues = await getIssues(fetchImpl, config, pr.number);
        return await recordFailure(finding, 'gate-failed', 'SonarQube quality gate failed', issues, pr, log, exec, worktree, config);
      }
    }
    await sleep(30_000);
  }
  return await recordFailure(finding, 'retry-later', 'SonarQube quality gate timed out after 20 minutes', [], pr, log);
}

async function recordFailure(finding, outcomeStatus, reason, issues, pr, log, exec, worktree, config) {
  const old = await upsertFinding(finding);
  const gateAttempts = (old.gateAttempts ?? 0) + 1;
  let outcome = { status: outcomeStatus, reason, issues, gateAttempts };
  if (gateAttempts >= 2 && outcomeStatus !== 'tests-failed') {
    if (pr && exec) {
      await exec('gh', ['pr', 'close', String(pr.number), '--repo', config.TARGET_REPO, '--comment', reason], { cwd: worktree });
    }
    outcome = { ...outcome, status: 'gave-up' };
    await markStep(finding.fingerprint, 'gate', outcome);
  } else {
    await upsertFinding({ ...finding, gateAttempts, lastGateIssues: issues });
  }
  await log({ event: 'gate', fingerprint: finding.fingerprint, data: outcome });
  return { fingerprint: finding.fingerprint, ...outcome };
}

async function getIssues(fetchImpl, config, pr) {
  const url = new URL(`${config.SONAR_HOST_URL.replace(/\/$/, '')}/api/issues/search`);
  url.searchParams.set('componentKeys', config.SONAR_TARGET_PROJECT_KEY);
  url.searchParams.set('pullRequest', String(pr));
  url.searchParams.set('resolved', 'false');
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${config.SONAR_TOKEN}` } });
  if (!response.ok) throw new Error(`Sonar issue search failed: HTTP ${response.status}`);
  const data = await response.json();
  return (data.issues ?? []).map(({ rule, message, component, line }) => ({
    rule, message, component: component?.replace(`${config.SONAR_TARGET_PROJECT_KEY}:`, '') ?? component, line,
  }));
}

function prBody(finding, projectKey, prNumber) {
  const line = finding.line ?? finding.normalizedLine ?? 'unknown';
  return `Finding: ${finding.title ?? finding.ruleId}\nRule: ${finding.ruleId ?? 'unknown'}\nFile: ${finding.file ?? 'unknown'}:${line}\nSonarQube: https://sonarcloud.io/project/issues?id=${encodeURIComponent(projectKey)}&pullRequest=${prNumber ?? ''}\n\nOpened by Lantern's night shift. This draft needs a human review.`;
}
function changedRanges(diff) {
  const ranges = [];
  let file;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) file = line.slice(6);
    else if (line.startsWith('@@ ')) {
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (match && file) {
        const start = Number(match[1]); const count = Number(match[2] ?? 1);
        ranges.push({ file, start, end: count === 0 ? start : start + count - 1 });
      }
    }
  }
  return ranges;
}
function coveredLine(line, range) { return Number.isInteger(Number(line)) && Number(line) >= range.start && Number(line) <= range.end; }
function escapeRegex(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export default gatekeep;
