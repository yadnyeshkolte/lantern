import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPatrol } from '../src/patrol.js';
import { list, markStep, upsertFinding } from '../src/ledger.js';

const finding = (fingerprint, tool, pkg, severity = 'MAJOR') => ({ fingerprint, tool, package: pkg, severity });

test('patrol runs scout, triage, and queue in order with the queue rules', async () => {
  const order = [];
  const findings = [
    finding('o1', 'osv', 'a', 'CRITICAL'),
    finding('s1', 'sonar', null, 'MAJOR'),
    finding('o2', 'osv', 'a', 'BLOCKER'),
    finding('s2', 'sonar', null, 'CRITICAL'),
    finding('o3', 'osv', 'b'),
    finding('human', 'sonar', null, 'BLOCKER'),
  ];
  const result = await runPatrol({
    directory: '/repo', projectKey: 'project', log: async () => {},
    scout: async (options) => { order.push('scout'); assert.equal(options.directory, '/repo'); return findings; },
    triage: async (items) => {
      order.push('triage');
      assert.equal(items, findings);
      return items.map((item) => ({ fingerprint: item.fingerprint, decision: item.fingerprint === 'human' ? 'needs-human' : 'auto-fix' }));
    },
  });
  order.push('queue');
  assert.deepEqual(order, ['scout', 'triage', 'queue']);
  assert.deepEqual(result.queue.map((item) => item.fingerprint), ['s2', 's1', 'o2', 'o3']);
  assert.equal(result.findings, findings);
});

test('queue overrides cached triage for malicious and bundled packages, but leaves open PRs alone', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lantern-patrol-deps-'));
  const previous = process.env.LANTERN_STATE_DIR;
  process.env.LANTERN_STATE_DIR = directory;
  const osv = (fingerprint, pkg, ruleId, version, fixedVersion, severity) => ({ ...finding(fingerprint, 'osv', pkg, severity), ruleId, version, fixedVersion });
  const findings = [
    osv('bundled', 'child', 'GHSA-child', '1.2.0', '1.2.1'),
    osv('nonbundled-copy', 'child', 'GHSA-child', '1.1.0', '1.2.1'),
    osv('mal', 'unsafe', 'MAL-1', '1.0.0', null),
    osv('also-mal', 'unsafe', 'GHSA-unsafe', '1.0.0', '1.1.0'),
    osv('already-open', 'unsafe', 'GHSA-open', '1.0.0', '1.1.0'),
    osv('first', 'safe', 'GHSA-1', '2.0.1', '2.9.1', 'BLOCKER'),
    osv('second', 'safe', 'GHSA-2', '2.0.1', '2.10.0'),
    osv('third', 'safe', 'GHSA-3', '2.1.0', '2.2.0'),
  ];
  const auto = { decision: 'auto-fix', reason: 'Cached' };
  try {
    await writeFile(join(directory, 'package-lock.json'), JSON.stringify({ packages: {
      'node_modules/@scope/parent/node_modules/child': { version: '1.2.0', inBundle: true },
      'node_modules/safe': { version: '2.1.0', inBundle: false },
    } }));
    for (const item of findings) {
      await upsertFinding(item.fingerprint === 'already-open' ? { ...item, prUrl: 'https://example.test/pull/1' } : item);
      await markStep(item.fingerprint, 'triage', auto);
    }
    const result = await runPatrol({ directory, scout: async () => findings, triage: async (items) => {
      const entries = await list();
      return items.map((item) => ({ fingerprint: item.fingerprint, ...entries.find((entry) => entry.fingerprint === item.fingerprint).steps.triage.result }));
    } });
    assert.deepEqual(result.queue.map(({ fingerprint, targetVersion, installedVersions }) => ({ fingerprint, targetVersion, installedVersions })), [
      { fingerprint: 'first', targetVersion: '2.10.0', installedVersions: ['2.0.1', '2.1.0'] },
    ]);
    const entries = await list();
    for (const { fingerprint, ...decision } of result.decisions) {
      const saved = entries.find((entry) => entry.fingerprint === fingerprint);
      assert.deepEqual(saved.steps.triage.result, decision);
      if (['bundled', 'nonbundled-copy'].includes(fingerprint)) assert.deepEqual(decision, { decision: 'needs-human', reason: 'bundled inside @scope/parent; upgrade the parent' });
      if (['mal', 'also-mal'].includes(fingerprint)) assert.deepEqual(decision, { decision: 'needs-human', reason: 'malicious: remove it, do not bump it' });
      if (fingerprint === 'already-open') assert.deepEqual(decision, auto);
    }
  } finally {
    if (previous === undefined) delete process.env.LANTERN_STATE_DIR;
    else process.env.LANTERN_STATE_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
