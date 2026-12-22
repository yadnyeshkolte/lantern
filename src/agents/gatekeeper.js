import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config as defaultConfig } from '../config.js';
import { isStepDone, list as listFindings, markStep, upsertFinding } from '../ledger.js';
import { npmFiles } from './npm-files.js';
import { verifyDeps } from './verify-deps.js';

const execFileAsync = promisify(execFile);
const defaultExec = async (cmd, args, options = {}) => {
  try {
    const result = await execFileAsync(cmd, args, { maxBuffer: 4 * 1024 * 1024, ...options });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    return { stdout: error.stdout ?? '', stderr: error.stderr ?? error.message, code: error.code ?? 1 };
  }
};

export async function gatekeep(finding, {
  worktree, baseBranch, log = async () => {}, exec = defaultExec,
  fetch: fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  config = defaultConfig, dependencyOptions = {},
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

  const changed = (await run('git', ['diff', '--name-only', '--no-renames', `${baseBranch}...HEAD`])).split('\n');
  const failedVerification = { log, exec, worktree, config };
  const verification = await verifyChangedDependencies(finding, changed, { exec, ...dependencyOptions, worktree, baseBranch }, log);
  if (verification?.status === 'failed') {
    const issues = Object.entries(verification.checks).filter(([, check]) => check.status === 'failed')
      .map(([rule, check]) => ({ rule, message: check.reason }));
    return recordFailure(finding, 'gate-failed', verification.reason, issues, failedVerification);
  }
  const testFailure = await runTargetTests({ run, exec, baseBranch, worktree, command: config.TARGET_TEST_COMMAND });
  if (testFailure) return recordFailure(finding, 'tests-failed', testFailure, [{ rule: 'target-tests', message: testFailure }], failedVerification);

  const origin = (await run('git', ['remote', 'get-url', 'origin'])).trim();
  const expectedOrigin = `https://github.com/${config.TARGET_REPO}`;
  if (!branch.startsWith('lantern/') || branch === config.TARGET_BRANCH || !new RegExp(`^${escapeRegex(expectedOrigin)}(?:\\.git)?$`).test(origin)) {
    throw new Error(`Refusing push: unsafe branch or origin (${branch}, ${origin})`);
  }
  const [head, branchHead] = (await run('git', ['rev-parse', 'HEAD', `refs/heads/${branch}`])).trim().split('\n');
  if (!head || head !== branchHead) throw new Error('Refusing push: worktree HEAD does not match the Lantern branch');
  await run('git', ['push', 'origin', branch]);
  const pr = await ensurePr(finding, { config, run, branch, verification });
  const sonar = await pollGate({ config, fetchImpl, sleep, pr, head });
  if (sonar === 'OK') return recordSuccess(finding, { pr, run, baseBranch, config, log, verification });
  if (sonar === 'ERROR') {
    const issues = await getIssues(fetchImpl, config, pr.number);
    return recordFailure(finding, 'gate-failed', 'SonarQube quality gate failed', issues, { ...failedVerification, pr });
  }
  return recordFailure(finding, 'retry-later', 'SonarQube quality gate timed out after 20 minutes', [], { log, pr });
}

async function verifyChangedDependencies(finding, changed, options, log) {
  if (finding.tool !== 'osv' && !changed.some((path) => npmFiles.includes(path))) return null;
  const result = await verifyDeps(finding, options);
  await log({ event: 'verify-deps', fingerprint: finding.fingerprint, data: result });
  return result;
}

async function runTargetTests({ run, exec, baseBranch, worktree, command }) {
  const jobs = command ? [['sh', ['-lc', command], 'Target tests']]
    : (await run('git', ['diff', '--name-only', `${baseBranch}...HEAD`])).split('\n')
      .filter((path) => path.endsWith('.js')).map((file) => ['node', ['--check', file], `node --check ${file}`]);
  for (const [program, args, label] of jobs) {
    const result = await exec(program, args, { cwd: worktree });
    if (result.code !== 0) return `${label} failed: ${result.stderr || result.stdout}`;
  }
  return null;
}

async function ensurePr(finding, { config, run, branch, verification }) {
  const listed = await run('gh', ['pr', 'list', '--repo', config.TARGET_REPO, '--base', config.TARGET_BRANCH, '--head', branch, '--state', 'open', '--json', 'number,url,isDraft']);
  let prs;
  try { prs = JSON.parse(listed); } catch { throw new Error('gh pr list returned invalid JSON'); }
  let pr = prs[0];
  const created = !pr;
  if (created) {
    const subject = (await run('git', ['log', '-1', '--format=%s'])).trim();
    const body = prBody(finding, config.SONAR_TARGET_PROJECT_KEY, undefined, verification);
    const output = await run('gh', ['pr', 'create', '--repo', config.TARGET_REPO, '--base', config.TARGET_BRANCH, '--head', branch, '--draft', '--title', subject, '--body', body]);
    pr = { url: output.trim().split('\n').at(-1) };
    const number = pr.url.match(/\/pull\/(\d+)/)?.[1];
    if (!number) throw new Error(`Could not determine PR number from gh output: ${output}`);
    pr.number = Number(number);
  }
  if (created || verification) {
    await run('gh', ['pr', 'edit', String(pr.number), '--repo', config.TARGET_REPO, '--body', prBody(finding, config.SONAR_TARGET_PROJECT_KEY, pr.number, verification)]);
  }
  await upsertFinding({ fingerprint: finding.fingerprint, gatePrUrl: pr.url });
  return pr;
}

async function pollGate({ config, fetchImpl, sleep, pr, head }) {
  const origin = config.SONAR_HOST_URL.replace(/\/$/, '');
  const listUrl = new URL(`${origin}/api/project_pull_requests/list`);
  listUrl.searchParams.set('project', config.SONAR_TARGET_PROJECT_KEY);
  const statusUrl = new URL(`${origin}/api/qualitygates/project_status`);
  statusUrl.searchParams.set('projectKey', config.SONAR_TARGET_PROJECT_KEY);
  statusUrl.searchParams.set('pullRequest', String(pr.number));
  const headers = { Authorization: `Bearer ${config.SONAR_TOKEN}` };
  const started = Date.now();
  while (Date.now() - started < 20 * 60 * 1000) {
    const list = await fetchImpl(listUrl, { headers });
    if (list.ok && await hasCurrentAnalysis(list, pr.number, head)) {
      const response = await fetchImpl(statusUrl, { headers });
      const status = response.ok ? (await response.json())?.projectStatus?.status : null;
      if (status === 'OK' || status === 'ERROR') return status;
    }
    await sleep(30_000);
  }
  return null;
}

async function hasCurrentAnalysis(response, number, head) {
  const data = await response.json();
  return data.pullRequests?.some((pr) => String(pr.key) === String(number) && pr.commit?.sha === head);
}

async function recordSuccess(finding, { pr, run, baseBranch, config, log, verification }) {
  const fp = finding.fingerprint;
  const body = prBody(finding, config.SONAR_TARGET_PROJECT_KEY, pr.number, verification, true);
  await run('gh', ['pr', 'edit', String(pr.number), '--repo', config.TARGET_REPO, '--body', body]);
  if (pr.isDraft !== false) await run('gh', ['pr', 'ready', String(pr.number), '--repo', config.TARGET_REPO]);
  const outcome = { status: 'opened', url: pr.url, number: pr.number };
  await markStep(fp, 'gate', outcome);
  const ranges = changedRanges(await run('git', ['diff', '-U0', `${baseBranch}...HEAD`]));
  for (const covered of await listFindings()) {
    if (covered.tool === 'osv' || covered.fingerprint === fp || covered.file !== finding.file || await isStepDone(covered.fingerprint, 'gate')) continue;
    if (!ranges.some((range) => range.file === covered.file && coveredLine(covered.line ?? covered.normalizedLine, range))) continue;
    const coveredOutcome = { status: 'covered', coveredBy: fp, url: pr.url };
    await upsertFinding({ ...covered, status: 'covered', prUrl: pr.url });
    await markStep(covered.fingerprint, 'gate', coveredOutcome);
    await log({ event: 'covered', fingerprint: covered.fingerprint, data: { message: `covered fp=${covered.fingerprint} by=${fp}` } });
  }
  await log({ event: 'gate', fingerprint: fp, data: outcome });
  return { fingerprint: fp, ...outcome };
}

async function recordFailure(finding, outcomeStatus, reason, issues, { pr, log, exec, worktree, config }) {
  const old = await upsertFinding(finding);
  const gateAttempts = (old.gateAttempts ?? 0) + 1;
  let outcome = { status: outcomeStatus, reason, issues, gateAttempts };
  await upsertFinding({ ...finding, gateAttempts, lastGateIssues: issues, lastGateStatus: outcomeStatus });
  if (gateAttempts >= 2) {
    if (pr && exec) {
      await exec('gh', ['pr', 'close', String(pr.number), '--repo', config.TARGET_REPO, '--comment', reason], { cwd: worktree });
    }
    outcome = { ...outcome, status: 'gave-up' };
    await markStep(finding.fingerprint, 'gate', outcome);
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

function prBody(finding, projectKey, prNumber, verification, sonarPassed = false) {
  const line = finding.line ?? finding.normalizedLine ?? 'unknown';
  let dependencySummary = verification ? '\n\nDependency verification: installs with `npm ci`; integrity hashes kept.' : '';
  if (verification?.checks.osv) {
    const remaining = verification.checks.osv.remainingAdvisories;
    dependencySummary += ` ${finding.ruleId} gone on rescan. Other advisories still reported for ${finding.package}: ${remaining.join(', ') || 'none'}.`;
  }
  return `Finding: ${finding.title ?? finding.ruleId}\nRule: ${finding.ruleId ?? 'unknown'}\nFile: ${finding.file ?? 'unknown'}:${line}\nSonarQube: https://sonarcloud.io/project/issues?id=${encodeURIComponent(projectKey)}&pullRequest=${prNumber ?? ''}${sonarPassed ? '\nSonarQube quality gate: passed' : ''}${dependencySummary}\n\nOpened by Lantern's night shift. Please review before merging.`;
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
