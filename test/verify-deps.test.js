import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyDeps } from '../src/agents/verify-deps.js';
import { scanOsv } from '../src/scanners/osv.js';
import { gatekeep } from '../src/agents/gatekeeper.js';

const finding = { fingerprint: '12345678abcdef00', tool: 'osv', package: 'child', ruleId: 'GHSA-child', aliases: ['CVE-child'] };
const registryEntry = { version: '1.2.3', resolved: 'https://registry.npmjs.org/child/-/child-1.2.3.tgz', integrity: 'sha512-fake' };
const unchanged = { version: '1.0.0', resolved: 'https://mirror.example/old.tgz', integrity: 'sha512-fake' };
const manifest = '{"dependencies":{"child":"1.2.3"}}';
const unaffected = { package: 'child', version: '1.2.3', ruleId: 'GHSA-unrelated' };
const historicalMal = { package: 'old', version: '1.0.0', ruleId: 'MAL-old' };
const newQs = { package: 'qs', version: '6.13.0', ruleId: 'GHSA-qs' };
const base = JSON.stringify({ packages: { 'node_modules/old': unchanged } });
const valid = JSON.stringify({ packages: {
  '': {}, 'node_modules/child': registryEntry, 'node_modules/old': unchanged,
  'node_modules/child/node_modules/bundled': { resolved: 'https://mirror.example/bundled.tgz', inBundle: true },
  'node_modules/linked': { resolved: 'packages/linked', link: true },
} });

async function fixture(run, { lock = valid, baseLock = base, installError, baseline = [unaffected, historicalMal], current = [unaffected, historicalMal], scan } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'lantern-verify-test-'));
  const calls = [];
  const options = { worktree: root, baseRef: 'base', tempRoot: root,
    exec: async (cmd, args, { cwd, timeout }) => {
      calls.push([cmd, ...args]);
      if (cmd === 'git') {
        assert.equal(cwd, root);
        if (args[0] === 'ls-tree' && baseLock === null) return { code: 0, stdout: '' };
        assert.equal(args[0], 'show');
        if (args[1] === 'base:package-lock.json' && baseLock === null) return { code: 128, stderr: 'path does not exist in base' };
        const blobs = { 'base:package-lock.json': baseLock, 'HEAD:package-lock.json': lock, 'HEAD:package.json': manifest };
        assert.ok(Object.hasOwn(blobs, args[1]));
        return { stdout: blobs[args[1]], code: 0 };
      }
      assert.equal(cmd, 'npm');
      assert.deepEqual(args, ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
      assert.equal(timeout, 180_000);
      assert.notEqual(cwd, root);
      assert.deepEqual((await readdir(cwd)).sort(), ['package-lock.json', 'package.json']);
      assert.equal(await readFile(join(cwd, 'package.json'), 'utf8'), manifest);
      assert.equal(await readFile(join(cwd, 'package-lock.json'), 'utf8'), lock);
      return { code: installError ? 1 : 0, stderr: installError };
    },
    scanner: async (directory, options) => {
      calls.push(['scan', directory]);
      assert.deepEqual(await readdir(directory), ['package-lock.json']);
      const text = await readFile(join(directory, 'package-lock.json'), 'utf8');
      if (scan) return scan(text, options, directory);
      return text === baseLock ? baseline : current;
    },
  };
  try { await run(options, calls); assert.deepEqual(await readdir(root), []); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('dependency verification uses isolated copies and lists remaining advisories', () => fixture(async (options, calls) => {
  const result = await verifyDeps(finding, options);
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.checks, {
    lockfile: { status: 'passed' }, integrity: { status: 'passed' },
    'npm ci': { status: 'passed' }, osv: { status: 'passed', remainingAdvisories: ['GHSA-unrelated'], introducedAdvisories: [] },
  });
  assert.equal(calls.filter(([cmd]) => cmd === 'scan').length, 2);
}));

test('advisory deltas compare each package across versions and aliases, and deduplicate across installed copies', () => {
  const childNew = { ...unaffected, ruleId: 'GHSA-new' };
  const otherNew = { ...childNew, package: 'new-child' };
  const baseline = [
    { ...unaffected, version: '1.0.0' },
    { ...unaffected, ruleId: 'CVE-existing', aliases: ['OSV-existing'] },
    { ...newQs, ruleId: 'GHSA-other', version: '6.12.0' },
  ];
  const current = [
    { ...newQs, ruleId: 'GHSA-other' }, newQs, otherNew, childNew, unaffected,
    { ...childNew, version: '1.2.4' }, { ...childNew, ruleId: 'OSV-new', aliases: ['GHSA-new'] },
    { ...unaffected, ruleId: 'GHSA-existing', aliases: ['CVE-existing'] },
    { ...unaffected, ruleId: 'OSV-existing' },
  ];
  return fixture(async (options) => {
    const result = await verifyDeps(finding, options);
    assert.equal(result.status, 'passed');
    assert.deepEqual(result.checks.osv, {
      status: 'passed', remainingAdvisories: ['GHSA-existing', 'GHSA-unrelated'],
      introducedAdvisories: [childNew, otherNew, newQs],
    });
  }, { current, baseline });
});

const withEntry = (entry) => JSON.stringify({ packages: { 'node_modules/child': entry } });

test('a non-OSV change can add its first lockfile without an advisory rescan', () => fixture(async (options, calls) => {
  const result = await verifyDeps({ tool: 'sonar' }, options);
  assert.equal(result.status, 'passed');
  assert.equal(result.checks.osv, undefined);
  assert.ok(!calls.some(([cmd]) => cmd === 'scan'));
}, { lock: withEntry(registryEntry), baseLock: null }));
for (const [label, setup, message] of [
  ['invalid candidate JSON', { lock: '{invalid' }, /lockfile:/],
  ['invalid base JSON', { baseLock: '{invalid' }, /lockfile:/],
  ['missing packages', { lock: '{}' }, /packages map/],
  ['missing integrity', { lock: withEntry({ ...registryEntry, integrity: '' }) }, /missing integrity hashes: node_modules\/child/],
  ['changed registry origin', { lock: withEntry({ ...registryEntry, resolved: 'https://registry.npmjs.org.evil.test/child.tgz' }) }, /Resolve changed or new entries from https:\/\/registry.npmjs.org\//],
  ['updated non-registry entry', { lock: JSON.stringify({ packages: { 'node_modules/old': { ...unchanged, integrity: 'sha512-changed' } } }) }, /Resolve changed or new entries.*node_modules\/old/],
  ['npm ci error', { installError: 'npm ERR! out of sync' }, /npm ci: npm ERR! out of sync/],
  ['remaining advisory on an older copy', { current: [{ ...unaffected, ruleId: finding.ruleId, version: '0.8.0' }] }, /still reported at 0.8.0/],
  ['alias match', { current: [{ ...unaffected, aliases: ['CVE-child'] }] }, /Clear GHSA-child from every copy/],
  ['new malicious dependency', { current: [{ ...historicalMal, ruleId: 'MAL-new' }] }, /Remove new malicious dependencies.*MAL-new/],
  ['malicious dependency on a changed version', { current: [{ ...historicalMal, version: '2.0.0' }] }, /Remove new malicious dependencies.*old@2.0.0/],
  ['scanner error on the base', { scan: async (text) => { if (text === base) throw new Error('scanner unavailable'); return []; } }, /scanner unavailable/],
  ['scanner parse error', { scan: (_text, _options, dir) => scanOsv(dir, { runner: async () => ({ stdout: '{bad-json' }) }) }, /osv:/],
  ['scanner schema error', { scan: async () => [{ package: 'child' }] }, /Invalid OSV findings/],
]) {
  test(`dependency verification fails closed: ${label}`, () => fixture(async (options, calls) => {
    const result = await verifyDeps(finding, options);
    assert.equal(result.status, 'failed');
    assert.match(result.reason, message);
    if (result.checks.integrity?.status === 'failed') assert.ok(!calls.some(([command]) => command === 'npm'));
  }, setup));
}

test('dependency verification fails closed on OSV timeout', () => fixture(async (options) => {
  const result = await verifyDeps(finding, { ...options, scanner: () => new Promise(() => {}), scanTimeout: 20 });
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /OSV lockfile scan timed out/);
}));

const checkPr = (introduced) => fixture(async (options, calls) => {
  const previous = process.env.LANTERN_STATE_DIR;
  // Keep the gate ledger outside the verifier's temporary directory assertion.
  const ledger = await mkdtemp(join(tmpdir(), 'lantern-verify-pr-'));
  process.env.LANTERN_STATE_DIR = ledger;
  const stdout = (value) => ({ code: 0, stdout: value });
  const mock = async (cmd, args, rest) => {
    if (cmd === 'npm' || args[0] === 'show') return options.exec(cmd, args, rest);
    calls.push([cmd, ...args]);
    if (cmd === 'git' && args[0] === 'diff') return stdout('package.json\npackage-lock.json');
    if (cmd === 'git' && args[0] === 'merge-base') return stdout('base');
    if (cmd === 'git' && args[0] === 'rev-parse') return stdout('current\ncurrent');
    if (cmd === 'git' && args[0] === 'remote') return stdout('https://github.com/owner/repo');
    if (cmd === 'gh' && args[1] === 'list') return stdout('[{"number":3,"url":"/pull/3","isDraft":false}]');
    return stdout('');
  };
  const cfg = { TARGET_REPO: 'owner/repo', TARGET_BRANCH: 'main', SONAR_HOST_URL: 'https://sonar.example', SONAR_TARGET_PROJECT_KEY: 'repo' };
  const fetch = async (url) => ({ ok: true, json: async () => url.pathname.endsWith('/list')
    ? { pullRequests: [{ key: '3', commit: { sha: 'current' } }] } : { projectStatus: { status: 'OK' } } });
  const events = [];
  try {
    const breaking = { ...finding, installedVersions: ['0.2.0'], targetVersion: '0.5.1', breaking: true };
    const result = await gatekeep(breaking, { worktree: options.worktree, baseBranch: 'main', config: cfg, fetch, exec: mock,
      dependencyOptions: { tempRoot: options.tempRoot, scanner: options.scanner }, log: async (event) => events.push(event) });
    assert.equal(result.status, 'opened');
    assert.ok(calls.findIndex(([cmd]) => cmd === 'npm') < calls.findIndex(([, command]) => command === 'push'));
    const edit = calls.findLast(([, cmd, verb]) => cmd === 'pr' && verb === 'edit');
    assert.match(edit.at(-1), /SonarQube quality gate: passed \(it does not check lockfiles; see dependency verification\)/);
    assert.match(edit.at(-1), /Version jump 0\.2\.0 -> 0\.5\.1 may contain breaking changes: test before merging\./);
    const remaining = introduced.length ? 'none' : 'GHSA-unrelated';
    assert.ok(edit.at(-1).includes(`installs with \`npm ci\`; integrity hashes kept. GHSA-child gone on rescan. Other advisories still reported for child: ${remaining}.`));
    if (introduced.length) {
      assert.match(edit.at(-1), /New advisories this upgrade brings in: qs@6\.13\.0 GHSA-qs, qs@6\.13\.0 GHSA-qs-extra\. Check these before merging\./);
    } else assert.doesNotMatch(edit.at(-1), /New advisories this upgrade/);
    assert.doesNotMatch(edit.at(-1), /This draft/);
    const verified = events.find((event) => event.event === 'verify-deps').data;
    assert.equal(verified.status, 'passed');
    assert.deepEqual(verified.checks.osv.introducedAdvisories, introduced);
  } finally {
    if (previous === undefined) delete process.env.LANTERN_STATE_DIR;
    else process.env.LANTERN_STATE_DIR = previous;
    await rm(ledger, { recursive: true, force: true });
  }
}, { current: introduced.length ? introduced : [unaffected] });

const prAdvisories = [newQs, { ...newQs, ruleId: 'GHSA-qs-extra' }];
for (const introduced of [[], prAdvisories]) {
  test(`an existing PR body reports what dependency verification checked (${introduced.length} new advisories)`, () => checkPr(introduced));
}
