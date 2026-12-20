import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { scanOsv } from '../src/scanners/osv.js';
import { scanGitleaks } from '../src/scanners/gitleaks.js';
import { scanSonar } from '../src/scanners/sonar.js';
import { scout } from '../src/agents/scout.js';

const fixture = async (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('OSV fixture extracts vulnerabilities and marks MAL ids malicious', async () => {
  const stdout = await fixture('osv-nodegoat.json');
  const findings = await scanOsv('.', { runner: async () => ({ stdout }) });
  assert.ok(findings.some((finding) => finding.ruleId === 'MAL-2023-462' && finding.severity === 'MALICIOUS'));
  assert.ok(findings.some((finding) => finding.package === 'fsevents' && finding.fixedVersion === '1.2.11'));
});

test('gitleaks fixture never returns secret-bearing properties or values', async () => {
  const stdout = await fixture('gitleaks-nodegoat.json');
  const findings = await scanGitleaks('.', { runner: async () => ({ stdout }) });
  assert.equal(findings[0].file, 'config/env/test.js');
  assert.equal(findings[0].line, 6);
  assert.equal(Object.keys(findings[0]).some((key) => /secret|match/i.test(key)), false);
  assert.equal(JSON.stringify(findings).includes('REDACTED'), false);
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
