import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanOsv } from '../src/scanners/osv.js';
import { scanGitleaks } from '../src/scanners/gitleaks.js';
import { scanSonar } from '../src/scanners/sonar.js';
import { scout } from '../src/agents/scout.js';
import { fingerprint } from '../src/ledger.js';

const fixture = async (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('OSV fixture emits one finding per vulnerability id with aliases and repo-relative file', async () => {
  const report = JSON.parse(await fixture('osv-nodegoat.json'));
  report.results[0].source.path = '/src/package-lock.json';
  const findings = await scanOsv('.', { runner: async () => ({ stdout: JSON.stringify(report) }) });
  const malicious = findings.filter((finding) => finding.ruleId === 'MAL-2023-462');
  assert.equal(malicious.length, 1);
  assert.equal(malicious[0].severity, 'MALICIOUS');
  assert.deepEqual(malicious[0].aliases, ['GHSA-xv2f-5jw4-v95m']);
  assert.equal(malicious[0].file, 'package-lock.json');
  assert.equal(findings.filter((finding) => finding.ruleId === 'GHSA-8r6j-v8pm-fqw3').length, 1);
  assert.equal(findings.find((finding) => finding.ruleId === 'GHSA-8r6j-v8pm-fqw3').severity, '9.8');
});

test('OSV chooses the fixed version for the installed range, including prereleases and gaps', async () => {
  const ranges = [{ type: 'SEMVER', events: [
    { introduced: '0' }, { fixed: '1.1.18' }, { introduced: '2.0.0' }, { fixed: '2.1.4' },
  ] }, { type: 'SEMVER', events: [{ introduced: '3.0.0-rc.2' }, { fixed: '3.0.6' }] },
  { type: 'SEMVER', events: [{ introduced: '4.0.0' }, { fixed: '5.0.9' }] }];
  const versions = ['1.1.17', '1.1.18', '2.0.1', '2.1.4', '3.0.0-rc.1', '3.0.0-rc.10', '4.9.2', '5.0.9', 'not-semver'];
  const packages = versions.map((version) => ({ package: { name: 'brace-expansion', version }, vulnerabilities: [
    { id: 'GHSA-example', affected: [{ package: { name: 'brace-expansion' }, ranges }] },
  ] }));
  const findings = await scanOsv('.', { runner: async () => ({ stdout: JSON.stringify({ results: [{ packages }] }) }) });
  assert.deepEqual(findings.map((finding) => finding.fixedVersion), ['1.1.18', null, '2.1.4', null, null, '3.0.6', '5.0.9', null, null]);
});

test('OSV does not accept a failed scanner that produces an empty JSON report', async () => {
  const runner = async () => { throw Object.assign(new Error('scanner failed'), { code: 1, stdout: '{"results":null}' }); };
  await assert.rejects(scanOsv('.', { runner }), /without reporting findings/);
  await assert.rejects(scanOsv('.', { runner: async () => ({ stdout: '{}' }) }), /Invalid OSV report/);
});

test('gitleaks fixture never returns secret-bearing properties or values', async () => {
  const stdout = await fixture('gitleaks-nodegoat.json');
  const findings = await scanGitleaks('.', { runner: async () => ({ stdout }) });
  assert.equal(findings[0].file, 'config/env/test.js');
  assert.equal(findings[0].line, 6);
  assert.equal(Object.keys(findings[0]).some((key) => /secret|match/i.test(key)), false);
  assert.equal(JSON.stringify(findings).includes('REDACTED'), false);
});

test('Docker scanner scripts resolve from Lantern, while the target stays relative to the caller', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-scan-cwd-'));
  const previous = process.cwd();
  const runner = (script, stdout) => async (command, args) => {
    assert.equal(command, 'bash');
    assert.deepEqual(args, [fileURLToPath(new URL(`../scripts/${script}`, import.meta.url)), './target']);
    assert.ok((await readFile(args[0], 'utf8')).startsWith('#!'));
    return { stdout };
  };
  try {
    process.chdir(dir);
    await scanOsv('./target', { runner: runner('scan-osv.sh', '{"results":[]}') });
    await scanGitleaks('./target', { runner: runner('scan-secrets.sh', '[]') });
  } finally { process.chdir(previous); await rm(dir, { recursive: true, force: true }); }
});

test('Sonar API requests both endpoints with bearer auth and paginates', async () => {
  const calls = [];
  const findings = await scanSonar('org_project', { host: 'https://sonar.example', token: 'token', pageSize: 1, fetchImpl: async (url, options) => {
    calls.push({ url: String(url), options });
    const page = Number(new URL(url).searchParams.get('p'));
    const items = page === 1 ? [{ key: 'one' }] : [];
    return { ok: true, json: async () => ({ issues: items, hotspots: items, paging: { pageIndex: page, pageSize: 1, total: page === 1 ? 2 : 1 } }) };
  } });
  assert.equal(findings.length, 2);
  const normalized = await scout({ projectKey: 'org_project', directory: '.', scanners: { sonar: async () => [{ rule: 'S123', component: 'yadnyeshkolte_NodeGoat:app/routes/x.js', line: 12 }], osv: async () => [], gitleaks: async () => [] } });
  assert.equal(normalized[0].file, 'app/routes/x.js');
  assert.equal(normalized[0].fingerprint, fingerprint({ ...normalized[0], normalizedLine: 12 }));
  assert.equal(calls.length, 4);
  assert.ok(calls.every(({ options }) => options.headers.authorization === 'Bearer token'));
  assert.ok(calls.some(({ url }) => url.includes('/api/hotspots/search?')));
});

test('scout logs scanner failures and returns fingerprinted findings from successful scans', async () => {
  const events = [];
  const findings = await scout({ projectKey: 'p', directory: '.', scanners: { sonar: async () => { throw new Error('offline'); }, osv: async () => [], gitleaks: async () => [] }, log: async (event) => events.push(event) });
  assert.deepEqual(findings, []);
  assert.equal(events[0].event, 'scanner-error');
  assert.equal(events[0].data.tool, 'sonar');
});
