import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatekeep } from '../src/agents/gatekeeper.js';
import { isStepDone, list, upsertFinding } from '../src/ledger.js';

const cfg = { TARGET_REPO: 'owner/repo', TARGET_BRANCH: 'main', TARGET_TEST_COMMAND: '', SONAR_HOST_URL: 'https://sonarcloud.io', SONAR_TOKEN: 'token', SONAR_TARGET_PROJECT_KEY: 'owner_repo' };
async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-gate-'));
  const previous = process.cwd();
  try { process.chdir(dir); await run(dir); } finally { process.chdir(previous); await rm(dir, { recursive: true, force: true }); }
}
function harness({ prs = [], sonar = [], issues = [] } = {}) {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://github.com/owner/repo.git' };
    if (cmd === 'git' && args[0] === 'diff') return { code: 0, stdout: args.includes('-U0') ? 'diff --git a/app.js b/app.js\n--- a/app.js\n+++ b/app.js\n@@ -4,3 +4,1 @@\n' : '' };
    if (cmd === 'git' && args[0] === 'log') return { code: 0, stdout: 'fix: safe change' };
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(prs) };
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') return { code: 0, stdout: 'https://github.com/owner/repo/pull/12\n' };
    return { code: 0, stdout: '' };
  };
  const fetch = async (url) => ({ status: 200, ok: true, json: async () => url.pathname.endsWith('/issues/search') ? { issues } : sonar.shift() ?? { projectStatus: { status: 'OK' } } });
  return { calls, exec, fetch };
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

test('red gate returns sanitized Sonar issues and leaves the step open', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness({ sonar: [{ projectStatus: { status: 'ERROR' } }], issues: [{ rule: 'R1', message: 'bad', component: 'owner_repo:src/app.js', line: 4, effort: 'ignored' }] });
  const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async () => {} });
  assert.equal(result.status, 'gate-failed');
  assert.deepEqual(result.issues, [{ rule: 'R1', message: 'bad', component: 'src/app.js', line: 4 }]);
  assert.equal(await isStepDone(item.fingerprint, 'gate'), false);
}));

test('quality gate timeout returns retry-later', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness({ sonar: Array.from({ length: 50 }, () => ({ projectStatus: { status: 'NONE' } })) });
  const originalNow = Date.now; let now = 0; Date.now = () => now;
  try {
    const result = await gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch, sleep: async (ms) => { now += ms; } });
    assert.equal(result.status, 'retry-later');
  } finally { Date.now = originalNow; }
}));

test('wrong git origin refuses before pushing', () => fixture(async (worktree) => {
  const item = finding(); await upsertFinding(item);
  const h = harness();
  const originalExec = h.exec;
  h.exec = async (cmd, args, options) => cmd === 'git' && args[0] === 'remote' ? { code: 0, stdout: 'https://github.com/other/repo' } : originalExec(cmd, args, options);
  await assert.rejects(gatekeep(item, { worktree, baseBranch: 'main', config: cfg, exec: h.exec, fetch: h.fetch }), /unsafe branch or origin/);
  assert.equal(h.calls.some((call) => call[1] === 'push'), false);
}));
