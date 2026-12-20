import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function scanOsv(directory, { runner = execFileAsync } = {}) {
  let stdout;
  try {
    ({ stdout } = await runner('bash', ['scripts/scan-osv.sh', directory], { maxBuffer: 32 * 1024 * 1024 }));
  } catch (error) {
    if (error.stdout && (error.code === 1 || error.code === '1')) stdout = error.stdout;
    else throw error;
  }
  const report = JSON.parse(stdout);
  const findings = [];
  for (const result of report.results ?? []) for (const item of result.packages ?? []) {
    const vulnerability = item.vulnerabilities?.[0];
    const ids = [...(item.groups ?? []).flatMap((group) => group.ids ?? []), ...(vulnerability ? [vulnerability.id, ...(vulnerability.aliases ?? [])] : [])].filter(Boolean);
    for (const ruleId of new Set(ids)) {
      const affected = vulnerability?.affected?.find((entry) => entry.package?.name === item.package?.name);
      const fixedVersion = affected?.ranges?.flatMap((range) => range.events ?? []).find((event) => event.fixed)?.fixed;
      findings.push({ tool: 'osv', ruleId, severity: ruleId.startsWith('MAL-') ? 'MALICIOUS' : (item.groups?.find((group) => group.ids?.includes(ruleId))?.max_severity || 'UNKNOWN'), title: vulnerability?.summary || vulnerability?.details || (ruleId.startsWith('MAL-') ? 'Malicious package' : ruleId), file: result.source?.path ?? null, line: null, package: item.package?.name ?? null, version: item.package?.version ?? null, fixedVersion: fixedVersion ?? null, url: vulnerability?.references?.[0]?.url ?? null });
    }
  }
  return findings;
}
