import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { functionModel } from '@future-agi/omega-core/testing';
import { triage } from '../src/agents/triage.js';
import { isStepDone, list } from '../src/ledger.js';

const originalDirectory = process.cwd();

async function inTempDirectory(run) {
  const directory = await mkdtemp(join(tmpdir(), 'lantern-triage-'));
  try {
    process.chdir(directory);
    await run();
  } finally {
    process.chdir(originalDirectory);
    await rm(directory, { recursive: true, force: true });
  }
}

test('triage records scripted decisions and does not re-triage completed fingerprints', async () => inTempDirectory(async () => {
  const finding = { fingerprint: 'abc123', tool: 'osv', ruleId: 'CVE-1', severity: 'HIGH', title: 'Fix available', file: 'package-lock.json', package: 'pkg', version: '1.2.0', fixedVersion: '1.2.1' };
  const first = await triage([finding]);
  assert.equal(first[0].decision, 'auto-fix');
  assert.equal(await isStepDone(finding.fingerprint, 'triage'), true);
  let calls = 0;
  const second = await triage([finding], { model: functionModel({ id: 'unexpected', respond: () => { calls += 1; return '[]'; } }) });
  assert.deepEqual(second, first);
  assert.equal(calls, 0);
}));

test('invalid model output falls back to rules and malicious packages require humans', async () => inTempDirectory(async () => {
  const events = [];
  const findings = [
    { fingerprint: 'mal123', tool: 'osv', ruleId: 'MAL-1', severity: 'MALICIOUS', title: 'Malicious package', package: 'evil', version: '1.0.0' },
    { fingerprint: 'safe123', tool: 'osv', ruleId: 'CVE-2', severity: 'HIGH', title: 'Vulnerability', package: 'safe', version: '1.0.0', fixedVersion: '1.0.1' },
  ];
  const result = await triage(findings, {
    model: functionModel({ id: 'broken', respond: () => 'not json' }),
    log: async (event) => events.push(event),
  });
  assert.deepEqual(result.map(({ decision }) => decision), ['needs-human', 'auto-fix']);
  assert.equal(events[0].event, 'triage-fallback');
  assert.equal((await list()).length, 2);
}));
