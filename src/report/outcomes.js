import { firstLine, getDecision, getStatus, titleOf } from './shared.js';

const failures = new Set(['failed', 'gate-failed', 'tests-failed', 'retry-later', 'blocked', 'gave-up']);
const verifiedLabels = {
  lockfile: 'The npm lockfile could not be read or used',
  integrity: 'The lockfile did not pass integrity checks',
  'npm ci': 'The dependencies could not be installed from the lockfile',
  osv: 'The advisory rescan did not clear the fix',
};

export function ledgerOutcomes(entries, events, start, end) {
  const logged = new Set(events.map(({ event, fingerprint }) => `${event}:${fingerprint}`));
  return entries.flatMap((entry) => ['fix', 'gate'].flatMap((name) => {
    const step = entry.steps?.[name];
    const time = Date.parse(step?.completedAt);
    if (!step?.result || !(time >= Date.parse(start) && time <= Date.parse(end)) || logged.has(`${name}:${entry.fingerprint}`)) return [];
    return [{ event: name, timestamp: step.completedAt, fingerprint: entry.fingerprint, data: step.result }];
  }));
}

export function isFixStart({ event, data }) {
  if (event === 'run') return true;
  const atFix = ['input', 'fix'].includes(data?.step) || /at step=(?:input|fix)\b/.test(data?.message ?? '');
  return event === 'resume' && (data?.fixPlanned ?? atFix);
}

function fixReason(data, entry) {
  if (data.reason) return firstLine(data.reason);
  const stderr = String(data.stderr ?? entry.lastFixError ?? '');
  if (data.tirionStarted === false) return firstLine(stderr) || 'Could not prepare the fix';
  const denied = /^permission: shell, (.+?), denied\b.*$/m.exec(stderr);
  if (denied) return `Tirion's headless permission mode blocked \`${denied[1]}\``;
  const cancelled = /^tirion: cancelled after (.+?)(?:,|$)/m.exec(stderr);
  if (cancelled) return `Tirion was stopped after ${cancelled[1]} (time limit)`;
  if (Number(data.exitCode) === 143) return 'Tirion was stopped (time limit)';
  return /^error: (.+)$/m.exec(stderr)?.[1].trim() || firstLine(stderr) || `Tirion exited with code ${data.exitCode ?? '?'}`;
}

function summarizeFailure(event, entry) {
  const data = event.data ?? {};
  const reason = event.event === 'fix' ? fixReason(data, entry) : firstLine(data.reason ?? data.message) || 'No failure reason recorded';
  const failureReason = data.status === 'gave-up' ? `Gave up: ${reason}` : reason;
  const willRetry = getDecision(entry)?.decision === 'auto-fix' && data.status !== 'gave-up' && getStatus(entry) !== 'gave-up';
  return { ...entry, fingerprint: event.fingerprint, failureReason, willRetry };
}

function countAttempts(events) {
  const started = new Set();
  let attempts = 0;
  let runs = 0;
  for (const event of events) {
    const fp = event.fingerprint;
    if (!fp) continue;
    if (isFixStart(event)) { started.add(fp); attempts++; runs++; }
    if (event.event !== 'fix') continue;
    const wasLogged = started.delete(fp);
    if (!wasLogged) attempts++;
    if (event.data?.tirionStarted === false) runs -= Number(wasLogged);
    else if (!wasLogged) runs++;
  }
  return { attempts, runs };
}

function isFailure(event, status) {
  if (event === 'finding-error') return true;
  return ['fix', 'gate', 'verify-deps'].includes(event) && failures.has(status);
}

export function fixOutcomes(events, byFp) {
  const latest = new Map();
  const gaveUp = new Set();
  for (const event of events) {
    const { fingerprint: fp, data } = event;
    if (!fp) continue;
    if (data?.status === 'gave-up') gaveUp.add(fp);
    if (isFailure(event.event, data?.status)) latest.set(fp, event);
    if (['no-change', 'opened', 'pr-opened'].includes(data?.status) || (data?.status === 'fixed' && latest.get(fp)?.event === 'fix')) latest.delete(fp);
  }
  const failed = [...latest].map(([fp, event]) => summarizeFailure(event, byFp.get(fp) ?? {}));
  return { ...countAttempts(events), failed, gaveUp: gaveUp.size };
}

function blockedReason(data) {
  const checks = Object.entries(data.checks ?? {}).filter(([, check]) => check.status === 'failed');
  return checks.map(([name, check]) => `${verifiedLabels[name] ?? 'Dependency verification failed'}: ${firstLine(check.reason)}`).join('; ')
    || firstLine(data.reason) || 'No reason recorded';
}

function introducedWarning(data, entry) {
  const advisories = data?.checks?.osv?.introducedAdvisories;
  if (data?.status !== 'passed' || !advisories?.length) return [];
  const label = data.package ?? entry.package ?? titleOf(entry);
  const advisory = data.ruleId ?? entry.ruleId;
  const packages = [...new Set(advisories.map((item) => item.package))].join(', ');
  const count = advisories.length;
  return [`The ${label} upgrade clears ${advisory} but brings in ${count} new ${count === 1 ? 'advisory' : 'advisories'} (${packages}).`];
}

export function dependencyOutcomes(events, byFp) {
  const verified = new Set();
  const blocked = [];
  const latest = new Map();
  for (const { event, fingerprint, data } of events) {
    if (event !== 'verify-deps') continue;
    latest.set(fingerprint, data);
    if (data?.status === 'passed') verified.add(fingerprint);
    if (data?.status !== 'failed') continue;
    const entry = byFp.get(fingerprint) ?? {};
    const label = data.package ?? entry.package ?? titleOf(entry);
    const advisory = data.ruleId ?? entry.ruleId;
    blocked.push(`Dependency gate blocked ${label}${advisory ? ` (${advisory})` : ''}: ${blockedReason(data)}`);
  }
  const introduced = [...latest].flatMap(([fp, data]) => introducedWarning(data, byFp.get(fp) ?? {}));
  return { verified: verified.size, blocked, introduced };
}
