import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, isStepDone, list, markStep, upsertFinding } from '../src/ledger.js';

const originalDirectory = process.cwd();

test('ledger persists steps, stable fingerprints, and ignores leftover tmp files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lantern-ledger-'));
  try {
    process.chdir(directory);
    const finding = { tool: 'sonar', ruleId: 'S123', file: 'src/a.js', normalizedLine: 4, package: 'pkg', version: '1.0' };
    const fp = fingerprint(finding);
    assert.equal(fp, fingerprint({ ...finding }));
    await upsertFinding({ ...finding, status: 'open' });
    await markStep(fp, 'fix', { commit: 'abc' });
    await writeFile(join('state', 'ledger.json.tmp'), '{ half-written');
    assert.equal(await isStepDone(fp, 'fix'), true);
    assert.deepEqual((await list({ status: 'open' })).map((item) => item.fingerprint), [fp]);
    assert.deepEqual(JSON.parse(await readFile(join('state', 'ledger.json'), 'utf8'))[fp].steps.fix.result, { commit: 'abc' });
  } finally {
    process.chdir(originalDirectory);
    await rm(directory, { recursive: true, force: true });
  }
});
