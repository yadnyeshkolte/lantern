import { createHash } from 'node:crypto';
import { scanSonar } from '../scanners/sonar.js';
import { scanOsv } from '../scanners/osv.js';
import { scanGitleaks } from '../scanners/gitleaks.js';

export function findingFingerprint(finding) {
  const key = [finding.tool, finding.ruleId, finding.file, finding.line ?? '', finding.package && finding.version ? `${finding.package}@${finding.version}` : ''].join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function normalizeSonar(item) {
  return { tool: 'sonar', ruleId: item.rule ?? (item.sonarKind === 'hotspot' ? `hotspot:${item.key}` : 'unknown'), severity: item.severity ?? item.vulnerabilityProbability ?? 'UNKNOWN', title: item.message ?? item.ruleName ?? 'Security hotspot', file: item.component ?? item.project ?? null, line: Number.isFinite(item.line) ? item.line : null, package: null, version: null, fixedVersion: null, url: item.url ?? null };
}

export async function scout({ projectKey, directory, log = async () => {}, scanners = {} }) {
  const jobs = [
    ['sonar', () => (scanners.sonar ?? scanSonar)(projectKey)],
    ['osv', () => (scanners.osv ?? scanOsv)(directory)],
    ['gitleaks', () => (scanners.gitleaks ?? scanGitleaks)(directory)],
  ];
  const results = await Promise.all(jobs.map(async ([tool, run]) => {
    try { return { tool, findings: await run() }; }
    catch (error) {
      await log({ event: 'scanner-error', level: 'error', agent: 'scout', data: { tool, message: error.message } });
      return { tool, findings: [] };
    }
  }));
  const findings = results.flatMap(({ tool, findings: items }) => items.map((item) => {
    const normalized = tool === 'sonar' ? normalizeSonar(item) : item;
    return { ...normalized, fingerprint: findingFingerprint(normalized) };
  }));
  return findings;
}

export default scout;
