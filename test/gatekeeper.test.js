import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatekeep } from '../src/agents/gatekeeper.js';
import { runOrResume } from '../src/workflow.js';
import { isStepDone, list, markStep, upsertFinding } from '../src/ledger.js';

const cfg = { TARGET_REPO: 'owner/repo', TARGET_BRANCH: 'main', TARGET_TEST_COMMAND: '', SONAR_HOST_URL: 'https://sonarcloud.io', SONAR_TOKEN: 'token', SONAR_TARGET_PROJECT_KEY: 'owner_repo' };
async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-gate-'));
  const previous = process.cwd();
  try { process.chdir(dir); await run(dir); } finally { process.chdir(previous); await rm(dir, { recursive: true, force: true }); }
}
const head = '1234567890abcdef';
function harness({ prs = [], sonar = [], commits = [], issues = [] } = {}) {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://github.com/owner/repo.git' };
    if (cmd === 'git' && args[0] === 'diff') return { code: 0, stdout: args.includes('-U0') ? 'diff --git a/app.js b/app.js\n--- a/app.js\n+++ b/app.js\n@@ -4,3 +4,1 @@\n' : '' };
    if (cmd === 'git' && args[0] === 'rev-parse') return { code: 0, stdout: `${head}\n${head}\n` };
    if (cmd === 'git' && args[0] === 'log') return { code: 0, stdout: 'fix: safe change' };
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(prs) };
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') return { code: 0, stdout: 'https://github.com/owner/repo/pull/12\n' };
    return { code: 0, stdout: '' };
  };
  const requests = [];
  const fetch = async (url) => {
    requests.push(url.pathname);
    const json = () => {
      if (url.pathname.endsWith('/issues/search')) return { issues };
      if (url.pathname.endsWith('/project_pull_requests/list')) {
        assert.equal(url.searchParams.get('project'), cfg.SONAR_TARGET_PROJECT_KEY);
        return { pullRequests: [{ key: String(prs[0]?.number ?? 12), commit: { sha: commits.shift() ?? head } }] };
      }
      return sonar.shift() ?? { projectStatus: { status: 'OK' } };
    };
    return { status: 200, ok: true, json };
  };
  return { calls, requests, exec, fetch };
}
const finding = () => ({ fingerprint: '12345678abcdef00', title: 'Safe fix', ruleId: 'R1', file: 'app.js', line: 4 });

test('green gate opens a draft PR, marks it ready, and records completion', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness();
  const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async () => {} });
  assert.equal(result.status, 'opened');
  assert.equal(await isStepDone(item.fingerprint, 'gate'), true);
  assert.equal(h.calls.some((call) => call[2] === 'create' && call.includes('--draft')), true);
  assert.equal(h.calls.some((call) => call[2] === 'ready'), true);
}));

test('green gate covers other pending findings in changed base lines', () => fixture(async (worktree) => {
  const item = finding(); const other = { ...finding(), fingerprint: 'other-fp', line: 6 };
  const outside = { ...finding(), fingerprint: 'outside-fp', line: 8 };
  await upsertFinding(item); await upsertFinding(other); await upsertFinding(outside);
  const h = harness();
  await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async () => {} });
  const entries = await list(); const covered = entries.find((entry) => entry.fingerprint === other.fingerprint);
  assert.equal(covered.status, 'covered'); assert.equal(covered.prUrl, 'https://github.com/owner/repo/pull/12');
  assert.deepEqual(covered.steps.gate.result, { status: 'covered', coveredBy: item.fingerprint, url: covered.prUrl });
  assert.equal(await isStepDone(outside.fingerprint, 'gate'), false);
}));

test('second run reuses an open PR rather than creating another', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness({ prs: [{ number: 7, url: 'https://github.com/owner/repo/pull/7', isDraft: true }] });
  const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async () => {} });
  assert.equal(result.number, 7);
  assert.equal(h.calls.some((call) => call[2] === 'create'), false);
}));

test('an existing PR never accepts Sonar status from before its pushed head', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness({ prs: [{ number: 7, url: '/pull/7', isDraft: true }], commits: ['previous-commit', head] });
  let sleeps = 0;
  const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async () => { sleeps++; } });
  assert.equal(result.status, 'opened');
  assert.equal(sleeps, 1);
  assert.deepEqual(h.requests, ['/api/project_pull_requests/list', '/api/project_pull_requests/list', '/api/qualitygates/project_status']);
}));

test('red gate returns sanitized Sonar issues and leaves the step open', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness({ sonar: [{ projectStatus: { status: 'ERROR' } }], issues: [{ rule: 'R1', message: 'bad', component: 'owner_repo:src/app.js', line: 4, effort: 'ignored' }] });
  const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async () => {} });
  assert.equal(result.status, 'gate-failed');
  assert.deepEqual(result.issues, [{ rule: 'R1', message: 'bad', component: 'src/app.js', line: 4 }]);
  assert.equal(await isStepDone(item.fingerprint, 'gate'), false);
}));

test('transient Sonar network, timeout, 429 and 5xx errors back off without logging credentials', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness();
  const events = []; const delays = [];
  const errors = [new TypeError(`failed to fetch ${cfg.SONAR_TOKEN}`), new DOMException('timeout', 'TimeoutError'), 429, 503];
  const fetch = async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    if (!errors.length) return h.fetch(url);
    const error = errors.shift();
    if (typeof error === 'number') return { ok: false, status: error };
    throw error;
  };
  const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch,
    log: async (event) => events.push(event), sleep: async (ms) => delays.push(ms) });
  assert.equal(result.status, 'opened');
  const retries = events.filter((event) => event.event === 'gate-retry');
  assert.deepEqual(retries.map(({ data }) => data.reason), ['SonarQube network error', 'SonarQube request timed out', 'SonarQube returned HTTP 429', 'SonarQube returned HTTP 503']);
  assert.deepEqual(delays, [5000, 10000, 15000, 15000]);
  assert.doesNotMatch(JSON.stringify(events), /token/);
}));

test('Sonar 401 and 403 fail immediately and never ready the PR', async () => {
  for (const status of [401, 403]) await fixture(async (worktree) => {
    const item = finding(); await upsertFinding(item);
    const h = harness();
    const fetch = async (url) => url.pathname.endsWith('/list') ? h.fetch(url) : { ok: false, status };
    await assert.rejects(gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch,
      sleep: async () => assert.fail('authorization failure was retried') }), new RegExp(`authorization failed \\(HTTP ${status}\\)`));
    assert.equal(await isStepDone(item.fingerprint, 'gate'), false);
    assert.ok(!h.calls.some((call) => call[2] === 'ready'));
  });
});

test('quality gate timeout returns retry-later', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness({ sonar: Array.from({ length: 50 }, () => ({ projectStatus: { status: 'NONE' } })) });
  const originalNow = Date.now; let now = 0; Date.now = () => now;
  try {
    const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async (ms) => { now += ms; } });
    assert.equal(result.status, 'retry-later');
  } finally { Date.now = originalNow; }
}));

test('repeated Sonar transient failures stay inside the 20-minute polling limit', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness();
  const originalNow = Date.now; let now = 0; Date.now = () => now;
  try {
    const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec,
      fetch: async () => ({ status: 503, ok: false }), sleep: async (ms) => { now += ms; } });
    assert.equal(result.status, 'retry-later');
    assert.equal(now, 20 * 60_000);
    assert.ok(!h.calls.some((call) => call[2] === 'ready'));
  } finally { Date.now = originalNow; }
}));

test('failing target tests reopen the fix and give up after two attempts', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  let fixes = 0;
  const options = {
    checkpointRoot: join(worktree, 'checkpoints'), baseBranch: 'main',
    fix: async () => {
      assert.equal(await isStepDone(item.fingerprint, 'fix'), false);
      fixes++;
      const outcome = { status: 'fixed' }; await markStep(item.fingerprint, 'fix', outcome);
      return outcome;
    },
    gate: (f) => gatekeep(f, {
      worktree, baseBranch: 'main', config: { ...cfg, TARGET_TEST_COMMAND: 'test-command' },
      exec: async (cmd, args) => {
        if (cmd === 'git' && args[0] === 'diff') return { code: 0, stdout: '' };
        assert.equal(cmd, 'sh');
        return { code: 1, stderr: 'repair the test failure' };
      },
    }),
  };
  await runOrResume(item, options);
  assert.equal(await isStepDone(item.fingerprint, 'fix'), false);
  assert.match((await list())[0].lastGateIssues[0].message, /repair the test failure/);
  await runOrResume(item, options);
  const saved = (await list())[0];
  assert.equal(saved.status, 'gave-up');
  assert.equal(saved.steps.gate.result.gateAttempts, 2);
  assert.equal((await runOrResume(item, options)).status, 'skipped');
  assert.equal(fixes, 2);
}));

test('a non-OSV manifest diff also fails verification before tests or push', () => fixture(async (worktree) => {
  const item = { ...finding(), tool: 'sonar' }; await upsertFinding(item);
  const events = [];
  const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg,
    exec: async (cmd, args) => {
      assert.equal(cmd, 'git');
      if (args[0] === 'diff') return { code: 0, stdout: 'app.js\npackage.json\n' };
      if (args[0] === 'merge-base') return { code: 0, stdout: 'base' };
      assert.equal(args[0], 'show');
      return { code: 0, stdout: '{broken' };
    },
    fetch: async () => assert.fail('Sonar poll began'), log: async (event) => events.push(event),
  });
  assert.equal(result.status, 'gate-failed');
  assert.equal(result.issues[0].rule, 'lockfile');
  assert.equal(events.find((event) => event.event === 'verify-deps').data.status, 'failed');
}));

test('wrong git origin refuses before pushing', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness();
  const originalExec = h.exec;
  h.exec = async (cmd, args, options) => cmd === 'git' && args[0] === 'remote' ? { code: 0, stdout: 'https://github.com/other/repo' } : originalExec(cmd, args, options);
  await assert.rejects(gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch }), /unsafe branch or origin/);
  assert.equal(h.calls.some((call) => call[1] === 'push'), false);
}));
