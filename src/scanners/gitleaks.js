import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const script = fileURLToPath(new URL('../../scripts/scan-secrets.sh', import.meta.url));

export async function scanGitleaks(directory, { runner = execFileAsync } = {}) {
  let stdout;
  try {
    ({ stdout } = await runner('bash', [script, directory], { maxBuffer: 32 * 1024 * 1024 }));
  } catch (error) {
    if (error.stdout && (error.code === 1 || error.code === '1')) stdout = error.stdout;
    else throw error;
  }
  const report = JSON.parse(stdout);
  return report.map(({ RuleID, File, StartLine }) => ({ tool: 'gitleaks', ruleId: RuleID ?? 'unknown', severity: 'HIGH', title: 'Potential secret detected', file: File ?? null, line: Number.isFinite(StartLine) ? StartLine : null, package: null, version: null, fixedVersion: null, url: null }));
}
