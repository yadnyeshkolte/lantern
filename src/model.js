import { functionModel, createLiveModel } from '@future-agi/omega-core/testing';

export function createModel() {
  if (process.env.OMEGA_LIVE_MODEL) {
    return createLiveModel(process.env.OMEGA_LIVE_MODEL);
  }
  return functionModel({
    id: 'triage-rules',
    respond(request) {
      const findings = JSON.parse(request.messages.at(-1).content);
      return JSON.stringify(findings.map((finding) => classifyFinding(finding)));
    },
  });
}

export function classifyFinding(finding) {
  const rule = `${finding.ruleId ?? ''} ${finding.title ?? ''}`.toLowerCase();
  if (finding.tool === 'gitleaks' || /secret|credential|token|password/.test(rule)) {
    return decision(finding, 'needs-human', 'A leaked secret must be removed and rotated.');
  }
  if (/auth|crypto|cryptograph/.test(rule)) {
    return decision(finding, 'needs-human', 'Authentication or cryptographic design requires human review.');
  }
  if (Number(finding.affectedFiles ?? finding.fileCount) > 3) {
    return decision(finding, 'needs-human', 'The finding affects more than three files.');
  }
  if (/hotspot/.test(finding.ruleId ?? '') && String(finding.severity).toUpperCase() === 'LOW') {
    return decision(finding, 'skip', 'Low-severity hotspot.');
  }
  if (/^test(?:s)?\//i.test(finding.file ?? '') || /(?:^|\/)__tests__(?:\/|$)/i.test(finding.file ?? '')) {
    return decision(finding, 'skip', 'Finding is in test-only code.');
  }
  if (finding.tool === 'osv' && finding.fixedVersion) {
    const currentMajor = Number(String(finding.version ?? '').replace(/^v/, '').split('.')[0]);
    const fixedMajor = Number(String(finding.fixedVersion).replace(/^v/, '').split('.')[0]);
    if (Number.isFinite(currentMajor) && Number.isFinite(fixedMajor) && currentMajor !== fixedMajor) {
      return decision(finding, 'needs-human', 'A major-version dependency bump requires human review.');
    }
    return decision(finding, 'auto-fix', 'A fixed patch/minor dependency version is available.');
  }
  if (finding.tool === 'sonar' && /vulnerabilit|injection|xss|weak hash|cookie|eval|path traversal/.test(rule)) {
    return decision(finding, 'auto-fix', 'Known local security remediation candidate.');
  }
  return decision(finding, 'needs-human', 'The finding is not covered by a safe automatic remediation rule.');
}

function decision(finding, value, reason) {
  return { fingerprint: finding.fingerprint, decision: value, reason };
}
