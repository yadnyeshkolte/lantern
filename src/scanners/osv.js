import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { compareVersions } from '../versions.js';

export const isMalicious = (finding) => finding.ruleId?.startsWith('MAL-');

function affectedEvent(events, installed) {
  if (compareVersions(installed, installed) === null) return null;
  let affected = false;
  for (const event of events) {
    if (event.introduced) {
      const start = compareVersions(installed, event.introduced);
      affected = event.introduced === '0' || (start !== null && start >= 0);
    }
    const end = event.fixed ?? event.last_affected ?? event.limit;
    if (!end) continue;
    const order = compareVersions(installed, end);
    if (affected && order !== null && (order < 0 || order === 0 && event.last_affected)) return event;
    affected = false;
  }
  return affected ? {} : null;
}

export function affectsVersion(ranges, version) {
  return ranges.some((events) => affectedEvent(events, version) !== null);
}

const execFileAsync = promisify(execFile);
const script = fileURLToPath(new URL('../../scripts/scan-osv.sh', import.meta.url));

export async function scanOsv(directory, { runner = execFileAsync, timeout = 180_000, signal } = {}) {
  let stdout;
  let reportedVulnerabilities = false;
  try {
    ({ stdout } = await runner('bash', [script, directory], { maxBuffer: 32 * 1024 * 1024, timeout, signal }));
  } catch (error) {
    if (!error.stdout || ![1, '1'].includes(error.code) || error.killed || error.signal) throw error;
    stdout = error.stdout;
    reportedVulnerabilities = true;
  }
  const report = JSON.parse(stdout);
  if (!report || !Object.hasOwn(report, 'results') || (report.results !== null && !Array.isArray(report.results))) {
    throw new Error('Invalid OSV report: expected results');
  }
  const findings = parseFindings(report.results ?? []);
  if (reportedVulnerabilities && !findings.length) throw new Error('OSV exited with code 1 without reporting findings');
  return findings;
}

function parseFindings(results) {
  const findings = [];
  for (const result of results) {
    if (!Array.isArray(result?.packages)) throw new Error('Invalid OSV report: expected packages');
    for (const item of result.packages) {
      if (!Array.isArray(item?.vulnerabilities)) throw new Error('Invalid OSV report: expected vulnerabilities');
      for (const vulnerability of item.vulnerabilities) findings.push(normalizeFinding(item, vulnerability, result.source));
    }
  }
  return findings;
}

function normalizeFinding(item, vulnerability, source) {
  const ruleId = vulnerability.id;
  const { name, version } = item.package ?? {};
  if (!ruleId || !name || !version) throw new Error('Invalid OSV report: incomplete vulnerability');
  const malicious = ruleId.startsWith('MAL-');
  const group = item.groups?.find((entry) => entry.ids?.includes(ruleId));
  const affected = (vulnerability.affected ?? []).filter((entry) => entry.package?.name === name);
  const affectedVersions = affected.flatMap((entry) => entry.versions ?? []);
  const affectedRanges = affected.flatMap((entry) => entry.ranges ?? [])
    .filter((range) => range.type !== 'GIT').map((range) => range.events ?? []);
  const fixedVersion = affectedRanges.map((events) => affectedEvent(events, version)?.fixed).find(Boolean);
  return {
    tool: 'osv', ruleId, aliases: vulnerability.aliases ?? [], severity: malicious ? 'MALICIOUS' : (group?.max_severity || 'UNKNOWN'),
    title: vulnerability.summary || vulnerability.details || (malicious ? 'Malicious package' : ruleId),
    file: (source?.path ?? null)?.replace(/^\/src\//, ''), line: null, package: name, version,
    fixedVersion: fixedVersion ?? null, affectedRanges, affectedVersions, url: vulnerability.references?.[0]?.url ?? null,
  };
}
