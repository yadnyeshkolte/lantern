import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const stateDirectory = () => process.env.LANTERN_STATE_DIR || 'state';
const ledgerPath = () => join(stateDirectory(), 'ledger.json');

export function fingerprint(finding) {
  const key = ['tool', 'ruleId', 'file', 'normalizedLine', 'package@version']
    .map((field) => {
      if (field === 'package@version') {
        return finding.package && finding.version ? `${finding.package}@${finding.version}` : '';
      }
      return finding[field] ?? '';
    })
    .join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

async function readLedger() {
  try {
    const parsed = JSON.parse(await readFile(ledgerPath(), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function writeLedger(ledger) {
  const path = ledgerPath();
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  await rename(temporary, path);
}

export async function upsertFinding(finding) {
  const fp = finding.fingerprint || fingerprint(finding);
  const ledger = await readLedger();
  const previous = ledger[fp] || {};
  ledger[fp] = {
    ...previous,
    ...finding,
    fingerprint: fp,
    steps: previous.steps || finding.steps || {},
    firstSeen: previous.firstSeen || finding.firstSeen || new Date().toISOString(),
    lastSeen: new Date().toISOString(),
  };
  await writeLedger(ledger);
  return ledger[fp];
}

export async function markStep(fp, step, result) {
  const ledger = await readLedger();
  if (!ledger[fp]) throw new Error(`Unknown finding: ${fp}`);
  ledger[fp].steps ??= {};
  ledger[fp].steps[step] = { done: true, result, completedAt: new Date().toISOString() };
  await writeLedger(ledger);
  return ledger[fp].steps[step];
}

export async function reopenStep(fp, step) {
  const ledger = await readLedger();
  if (!ledger[fp]) throw new Error(`Unknown finding: ${fp}`);
  ledger[fp].steps ??= {};
  const current = ledger[fp].steps[step];
  ledger[fp].steps[step] = { done: false, ...(current?.result === undefined ? {} : { previous: current.result }) };
  await writeLedger(ledger);
  return ledger[fp].steps[step];
}

export async function resetForRequeue(fp, reason) {
  const ledger = await readLedger();
  const entry = ledger[fp];
  if (!entry) throw new Error(`Unknown finding: ${fp}`);
  const reset = {
    status: 'pending', prUrl: null, gatePrUrl: null, coveredBy: null,
    fixAttempts: 0, gateAttempts: 0, lastGateStatus: null, lastFixError: null,
    lastGateIssues: [{ rule: 'manual-requeue', message: reason }],
    steps: { ...entry.steps, fix: { done: false }, gate: { done: false } },
  };
  if (Object.keys(reset).every((key) => isDeepStrictEqual(reset[key], entry[key]))) return false;
  Object.assign(entry, reset);
  await writeLedger(ledger);
  return true;
}

export async function isStepDone(fp, step) {
  const ledger = await readLedger();
  return ledger[fp]?.steps?.[step]?.done === true;
}

export async function list({ status } = {}) {
  const entries = Object.values(await readLedger());
  return status === undefined ? entries : entries.filter((finding) => finding.status === status);
}
