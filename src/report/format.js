import { escapeHtml, firstLine, formatTime, getDecision, getGate, getLine, getStatus, isFailed, titleOf } from './shared.js';

export function buildSections({ shiftId, startedAt, endedAt, entries, events, patrolLines }) {
  const byFp = new Map(entries.map((entry) => [entry.fingerprint, entry]));
  const gateEvents = events.filter((event) => ['fix', 'gate', 'scanner-error'].includes(event.event));
  const lines = patrolLines ?? gateEvents.map((event) => templateEvent(event, byFp));
  const fixed = entries.filter((entry) => ['opened', 'pr-opened'].includes(getGate(entry)?.status));
  const needs = entries.filter((entry) => getDecision(entry)?.decision === 'needs-human');
  const failed = entries.filter(isFailed);
  const skipped = entries.filter((entry) => getDecision(entry)?.decision === 'skip');
  const queued = entries.filter((entry) => getDecision(entry)?.decision === 'auto-fix' && !entry.steps?.fix?.result);
  const groups = groupNeeds(needs);
  const duration = durationText(startedAt, endedAt);
  const summary = `${fixed.length} fix${fixed.length === 1 ? '' : 'es'} ready (Sonar gate green ✅), ${needs.length} need${needs.length === 1 ? 's' : ''} you, ${queued.length} queued for the next shift.`;
  const header = `🏮 Lantern: shift handover, ${formatTime(endedAt ?? new Date())} IST\n${summary}`;
  const patrol = lines.length ? lines.join('\n') : 'No patrol events recorded.';
  const covered = entries.filter((entry) => entry.status === 'covered');
  const fixedText = fixed.length ? fixed.map((entry) => {
    const gate = getGate(entry);
    const also = covered.filter((item) => item.steps?.gate?.result?.coveredBy === entry.fingerprint);
    return `- ${titleOf(entry)} — ${entry.file ?? 'unknown'}:${getLine(entry)} — ${gate.url ?? `PR #${gate.number ?? 'unknown'}`} — SonarQube gate: passed${also.length ? `\n  also covers ${also.length} finding${also.length === 1 ? '' : 's'}: ${also.map((item) => `${titleOf(item)} (${item.file ?? 'unknown'}:${getLine(item)})`).join(', ')}` : ''}`;
  }).join('\n') : 'No fixes passed the SonarQube gate tonight.';
  const needsText = formatNeeds(groups);
  const failedText = failed.length ? failed.map((entry) => `- ${titleOf(entry)} — ${failureReason(entry)}`).join('\n') : 'No failures tonight.';
  const stats = `Patrolled ${duration} · ${entries.length} findings · ${fixed.length} fixed · ${needs.length} for you · ${failed.length} failed · ${skipped.length} skipped · ${queued.length} queued for the next shift · ${covered.length} covered`;
  return { shiftId, header, summary, patrol, fixedText, needsText, failedText, stats, fixed, covered, needs, failed, skipped, queued, groups, lines };
}

export function renderMarkdown(section) {
  return [section.header, '', '## Patrol log', section.patrol, '', '## ✅ Fixed', section.fixedText, '', '## ⚠️ Needs you', section.needsText, '', '## ❌ Failed', section.failedText, '', section.stats, ''].join('\n');
}

export function renderHtml(section) {
  const entries = (items, body) => items.map((item) => `<li>${escapeHtml(body(item))}</li>`).join('');
  const fullGroup = (items, body) => {
    const visible = items.slice(0, 10);
    const more = items.length > 10 ? `<details><summary>Show all ${items.length} findings</summary><ul>${entries(items.slice(10), body)}</ul></details>` : '';
    return `<ul>${entries(visible, body)}</ul>${more}`;
  };
  const needsGroups = Object.entries(section.groups).map(([name, items]) => items.length ? `<h3>${escapeHtml(name)}</h3>${fullGroup(items, needLine)}` : '').join('') || '<p>Nothing needs a human tonight.</p>';
  const fixedHtml = section.fixed.length ? `<ul>${entries(section.fixed, (item) => `${titleOf(item)} — ${item.file ?? 'unknown'}:${getLine(item)} — ${getGate(item).url ?? `PR #${getGate(item).number ?? 'unknown'}`} — SonarQube gate: passed`)}</ul>` : `<p>${escapeHtml(section.fixedText)}</p>`;
  const failedHtml = section.failed.length ? `<ul>${entries(section.failed, (item) => `${titleOf(item)} — ${failureReason(item)}`)}</ul>` : `<p>No failures tonight.</p>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Lantern shift report ${escapeHtml(section.shiftId)}</title><style>body{margin:0;background:#10151d;color:#e8edf5;font:16px/1.6 system-ui,sans-serif}main{max-width:900px;margin:3rem auto;padding:2rem}h1,h2{color:#f6bb53}h3{color:#9fc9ff}section,header,footer{background:#19222e;border:1px solid #293747;border-radius:12px;padding:1.2rem;margin:1rem 0}a{color:#9fc9ff}summary{cursor:pointer}code{color:#b8d8ff}</style><main><header><h1>${escapeHtml(section.header.split('\n')[0])}</h1><p>${escapeHtml(section.summary)}</p></header><section><h2>Patrol log</h2><ul>${entries(section.lines, (line) => line)}</ul></section><section><h2>✅ Fixed</h2>${fixedHtml}</section><section><h2>⚠️ Needs you</h2>${needsGroups}</section><section><h2>❌ Failed</h2>${failedHtml}</section><footer>${escapeHtml(section.stats)}</footer></main></html>`;
}

export function templateEvent(event, byFp) {
  const entry = byFp.get(event.fingerprint) ?? {};
  const time = formatTime(event.timestamp);
  if (event.event === 'scanner-error') return `${time}  ⚠️ ${safe(event.data?.tool ?? 'scanner')} scanner had trouble: ${firstLine(event.data?.message) || 'unknown error'}.`;
  const outcome = event.data ?? {};
  if (['opened', 'pr-opened'].includes(outcome.status)) return `${time}  Heard footsteps in ${safe(entry.file ?? 'the codebase')}. ${safe(titleOf(entry))}. Gate green → ${safe(outcome.url ?? `PR #${outcome.number ?? 'unknown'}`)}`;
  if (event.event === 'fix' && ['fixed', 'no-change'].includes(outcome.status)) return `${time}  ${safe(titleOf(entry))} in ${safe(entry.file ?? 'the codebase')} was patched; waiting for the gate.`;
  return `${time}  ${safe(titleOf(entry))} in ${safe(entry.file ?? 'the codebase')}: ${safe(outcome.status ?? 'event')} — ${safe(firstLine(outcome.reason ?? entry.lastFixError) || 'see finding details')}.`;
}

export function needLine(entry) {
  if (entry.tool === 'gitleaks') return `Leaked secret (${entry.ruleId ?? 'gitleaks'}): ${entry.file ?? 'unknown'}:${getLine(entry)} — the key is BURNED, rotate it.`;
  if (/^MAL-/i.test(String(entry.ruleId ?? '')) || String(entry.severity).toUpperCase() === 'MALICIOUS') return `${entry.ruleId ?? 'Malicious package'} ${entry.package ?? titleOf(entry)} — remove it, do not bump.`;
  if (/major-version/i.test(getDecision(entry)?.reason ?? '')) {
    const count = entry.vulnerabilityCount ?? entry.count ?? 1;
    return `${entry.package ?? titleOf(entry)} — ${count} ${count === 1 ? 'vulnerability' : 'vulnerabilities'} (major-version upgrade requires human review).`;
  }
  return `${titleOf(entry)} — ${entry.file ?? (entry.package ?? 'unknown')}:${getLine(entry)}`;
}

function formatNeeds(groups) {
  return Object.entries(groups).map(([name, items]) => {
    if (!items.length) return null;
    const shown = items.slice(0, 10).map(needLine);
    if (items.length > 10) shown.push(`+${items.length - 10} more`);
    return `### ${name}\n${shown.map((line) => `- ${line}`).join('\n')}`;
  }).filter(Boolean).join('\n\n') || 'Nothing needs a human tonight.';
}
function groupNeeds(entries) {
  const groups = { 'Leaked secrets': [], 'Malicious packages': [], 'Major-version upgrades': [], Other: [] };
  for (const entry of entries) {
    if (entry.tool === 'gitleaks') groups['Leaked secrets'].push(entry);
    else if (/^MAL-/i.test(String(entry.ruleId ?? '')) || String(entry.severity).toUpperCase() === 'MALICIOUS') groups['Malicious packages'].push(entry);
    else if (getDecision(entry)?.reason && /major-version/i.test(getDecision(entry).reason)) groups['Major-version upgrades'].push(entry);
    else groups.Other.push(entry);
  }
  const majors = new Map();
  for (const entry of groups['Major-version upgrades']) {
    const name = entry.package ?? titleOf(entry);
    const current = majors.get(name) ?? { ...entry, vulnerabilityCount: 0 };
    current.vulnerabilityCount += Number(entry.vulnerabilityCount ?? entry.count ?? 1);
    majors.set(name, current);
  }
  groups['Major-version upgrades'] = [...majors.values()].sort((a, b) => b.vulnerabilityCount - a.vulnerabilityCount || String(a.package ?? titleOf(a)).localeCompare(String(b.package ?? titleOf(b))));
  return groups;
}
function failureReason(entry) {
  const reason = firstLine(entry.lastFixError) || firstLine(getGate(entry)?.reason) || (entry.lastGateIssues ?? []).map((issue) => issue.rule).filter(Boolean).join(', ');
  return reason || getStatus(entry) || 'No failure reason recorded.';
}
function durationText(start, end) {
  if (!start || !end || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end))) return 'unknown';
  const minutes = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60000));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const safe = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
