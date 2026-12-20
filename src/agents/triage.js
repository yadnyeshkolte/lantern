import { OmegaRuntime } from '@future-agi/omega-core';
import { createModel, classifyFinding } from '../model.js';
import { isStepDone, markStep, upsertFinding } from '../ledger.js';

const decisions = new Set(['auto-fix', 'needs-human', 'skip']);
const instructions = 'Classify each finding and return only a JSON array. Each object must contain fingerprint, decision (auto-fix, needs-human, or skip), and a short reason. Never include other fields. MALICIOUS packages must be needs-human: remove them, do not bump them.';

export async function triage(findings, { log = async () => {}, model = createModel() } = {}) {
  const pending = [];
  const results = [];
  for (const finding of findings) {
    const stored = await upsertFinding(finding);
    const fp = stored.fingerprint;
    if (await isStepDone(fp, 'triage')) {
      results.push({ fingerprint: fp, ...stored.steps.triage.result });
    } else {
      pending.push({ ...finding, fingerprint: fp });
    }
  }
  if (!pending.length) return results;

  const safeInput = pending.map(({ fingerprint, tool, ruleId, severity, title, file, package: packageName, version, fixedVersion }) => ({
    fingerprint, tool, ruleId, severity, title, file, package: packageName, version, fixedVersion,
  }));
  let parsed;
  try {
    const runtime = new OmegaRuntime();
    runtime.providers.register(model);
    const output = await runtime.run({ id: 'triage', name: 'Triage', instructions, model: model.id }, { input: JSON.stringify(safeInput) });
    parsed = validate(JSON.parse(output.content), pending);
  } catch (error) {
    await log({ event: 'triage-fallback', agent: 'triage', data: { reason: error.message } });
    parsed = pending.map(classifyFinding);
  }

  const byFingerprint = new Map(parsed.map((item) => [item.fingerprint, item]));
  for (const finding of pending) {
    const item = byFingerprint.get(finding.fingerprint);
    const result = finding.severity === 'MALICIOUS'
      ? { fingerprint: item.fingerprint, decision: 'needs-human', reason: 'Malicious package: remove it; do not bump it.' }
      : item;
    await markStep(finding.fingerprint, 'triage', { decision: result.decision, reason: result.reason });
    results.push(result);
  }
  return results;
}

function validate(value, findings) {
  if (!Array.isArray(value) || value.length !== findings.length) throw new Error('Model returned an invalid decision array');
  const expected = new Set(findings.map((finding) => finding.fingerprint));
  const seen = new Set();
  for (const item of value) {
    if (!item || !expected.has(item.fingerprint) || seen.has(item.fingerprint) || !decisions.has(item.decision) || typeof item.reason !== 'string' || !item.reason.trim()) {
      throw new Error('Model returned an invalid finding decision');
    }
    seen.add(item.fingerprint);
  }
  return value;
}

export default triage;
