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
    for (const vulnerability of item.vulnerabilities ?? []) {
      const ruleId = vulnerability.id;
      if (!ruleId) continue;
      const group = item.groups?.find((entry) => entry.ids?.includes(ruleId));
      const affected = vulnerability.affected?.find((entry) => entry.package?.name === item.package?.name);
      const fixedVersion = affected?.ranges?.flatMap((range) => range.events ?? []).find((event) => event.fixed)?.fixed;
      findings.push({ tool: 'osv', ruleId, aliases: vulnerability.aliases ?? [], severity: ruleId.startsWith('MAL-') ? 'MALICIOUS' : (group?.max_severity || 'UNKNOWN'), title: vulnerability.summary || vulnerability.details || (ruleId.startsWith('MAL-') ? 'Malicious package' : ruleId), file: (result.source?.path ?? null)?.replace(/^\/src\//, ''), line: null, package: item.package?.name ?? null, version: item.package?.version ?? null, fixedVersion: fixedVersion ?? null, url: vulnerability.references?.[0]?.url ?? null });
    }
  }
  return findings;
}
