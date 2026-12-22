import { escapeHtml, firstLine, formatTime, getDecision, getGate, getLine, titleOf } from './shared.js';
import { dependencyOutcomes, fixOutcomes } from './outcomes.js';

export function buildSections({ shiftId, startedAt, endedAt, entries, olderNeedsHuman = [], events, outcomes = [], patrolLines, targetTestCommand = '', tirionRuns }) {
  const byFp = new Map(entries.map((entry) => [entry.fingerprint, entry]));
  const gateEvents = events.filter((event) => ['fix', 'gate', 'scanner-error'].includes(event.event));
  const lines = patrolLines ?? gateEvents.map((event) => templateEvent(event, byFp));
  const shiftGateFingerprints = new Set(events.filter((event) => event.event === 'gate' && event.data?.number && ['opened', 'pr-opened'].includes(event.data?.status)).map((event) => event.fingerprint));
  const fixed = entries.filter((entry) => shiftGateFingerprints.has(entry.fingerprint));
  const earlierWaiting = entries.filter((entry) => ['opened', 'pr-opened'].includes(getGate(entry)?.status) && !shiftGateFingerprints.has(entry.fingerprint));
  const { attempts, failed, gaveUp, runs: inferredRuns } = fixOutcomes([...events, ...outcomes].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)), byFp);
  const dependency = dependencyOutcomes(events, byFp);
  const needs = entries.filter((entry) => getDecision(entry)?.decision === 'needs-human');
  const skipped = entries.filter((entry) => getDecision(entry)?.decision === 'skip');
  const lastQueue = events.findLast((event) => event.event === 'queue-waiting')?.data;
  const waiting = Number.isInteger(lastQueue?.count) ? lastQueue : null;
  const groups = groupNeeds(needs);
  const olderGroups = groupNeeds(olderNeedsHuman);
  const allGroups = groupNeeds([...needs, ...olderNeedsHuman]);
  const duration = durationText(startedAt, endedAt);
  const summary = `${fixed.length} fix${fixed.length === 1 ? '' : 'es'} ready; ${needs.length} need${needs.length === 1 ? '' : 's'} you.`;
  const hours = duration;
  const runs = tirionRuns ?? inferredRuns;
  const secretCount = allGroups['Leaked secrets'].length;
  const maliciousCount = allGroups['Malicious packages'].length;
  const urgent = [secretCount ? `${secretCount} leaked secret${secretCount === 1 ? '' : 's'} (rotate ${secretCount === 1 ? 'it' : 'them'})` : '', maliciousCount ? `${maliciousCount} malicious package${maliciousCount === 1 ? '' : 's'} (remove ${maliciousCount === 1 ? 'it' : 'them'})` : ''].filter(Boolean).join(', ');
  const patrol = lines.length ? lines.join('\n') : 'No patrol events recorded.';
  const covered = entries.filter((entry) => entry.status === 'covered');
  const wentWrong = [...queueNotice(events, waiting), ...buildWhatWentWrong(events, entries, targetTestCommand, failed, dependency)];
  const lastPatrol = [...events].reverse().find((event) => event.event === 'patrol');
  const patrolSummary = lastPatrol ? `${lastPatrol.data?.findings ?? 0} findings on patrol (${lastPatrol.data?.queue ?? 0} auto-fixable)` : `${entries.length} findings checked`;
  const problems = failed.length || dependency.blocked.length;
  const handover = [
    `🏮 ${hours} on patrol · ${patrolSummary} · ${runs} Tirion runs.`,
    fixed.length ? `✅ ${fixed.length} fix${fixed.length === 1 ? '' : 'es'} ready for review.` : '',
    problems ? `❌ ${failed.length} unresolved · ${dependency.blocked.length} dependency blocks. Details below.` : '',
    needs.length ? `👉 ${needs.length} need human review.` : olderNeedsHuman.length ? `👉 Nothing new needs you tonight; ${olderNeedsHuman.length} older items from earlier shifts still do.` : '',
    urgent ? `⚠️ Most urgent: ${urgent}.` : '',
  ].filter(Boolean);
  const header = handover.join('\n');
  const fixedText = fixed.length ? fixed.map((entry) => {
    const gate = getGate(entry);
    const also = covered.filter((item) => item.steps?.gate?.result?.coveredBy === entry.fingerprint);
    return `- ${titleOf(entry)} — ${entry.file ?? 'unknown'}:${getLine(entry)} — ${gate.url ?? `PR #${gate.number ?? 'unknown'}`} — SonarQube gate: passed${also.length ? `\n  also covers ${also.length} finding${also.length === 1 ? '' : 's'}: ${also.map((item) => `${titleOf(item)} (${item.file ?? 'unknown'}:${getLine(item)})`).join(', ')}` : ''}`;
  }).join('\n') : 'No fixes passed the SonarQube gate tonight.';
  const waitingText = earlierWaiting.length ? `\n\nStill waiting for review from earlier shifts: ${earlierWaiting.map((entry) => `#${getGate(entry)?.number ?? 'unknown'}`).join(', ')}` : '';
  const needsText = needs.length ? formatNeeds(groups, shiftId) : olderNeedsHuman.length ? `Nothing new needs you tonight; ${olderNeedsHuman.length} older items from earlier shifts still do.\n\n${formatNeeds(olderGroups, shiftId)}` : formatNeeds(groups, shiftId);
  const failedText = failed.length ? failed.map((entry) => `- ${titleOf(entry)} — ${entry.failureReason}${entry.willRetry ? ' — will be retried next shift' : ''}`).join('\n') : 'No failures tonight.';
  const queueStat = waiting ? ` · ${waiting.count} queued for the next shift` : '';
  const stats = `Patrolled ${duration} · ${patrolSummary} · ${fixed.length} fixed · ${needs.length} for you${olderNeedsHuman.length ? ` (${olderNeedsHuman.length} older)` : ''} · ${attempts} fix attempts · ${failed.length} failed · ${gaveUp} gave up · ${skipped.length} skipped${queueStat} · ${covered.length} covered`;
  return { shiftId, header, handover, summary, patrol, fixedText, waitingText, needsText, failedText, stats, fixed, earlierWaiting, covered, needs, olderNeedsHuman, failed, skipped, groups, olderGroups, lines, wentWrong, hours, tirionRuns: runs };
}

export function renderMarkdown(section) {
  const patrol = `<details>\n<summary>Patrol log</summary>\n\n${section.patrol}\n</details>`;
  return [section.header, '', '## 🩹 What went wrong', ...section.wentWrong.map((line) => `- ${line}`), '', '## ✅ Fixed', `${section.fixedText}${section.waitingText ?? ''}`, '', '## ⚠️ Needs you', section.needsText, '', '## ❌ Failed', section.failedText, '', patrol, '', section.stats, ''].join('\n');
}

export function renderHtml(section, voiceFilename = null) {
  const linkText = (value) => escapeHtml(value).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  const entries = (items, body) => items.map((item) => `<li>${linkText(body(item))}</li>`).join('');
  const fullGroup = (items, body) => `<ul>${entries(items.slice(0, 5), body)}</ul>${items.length > 5 ? `<details><summary>Show ${items.length - 5} more</summary><ul>${entries(items.slice(5), body)}</ul></details>` : ''}`;
  const needsGroups = [
    ...Object.entries(section.groups).map(([name, items]) => items.length ? `<h3>${escapeHtml(name)}</h3>${fullGroup(items, needLine)}` : ''),
    ...Object.entries(section.olderGroups ?? {}).map(([name, items]) => items.length ? `<h3>${escapeHtml(name)} — older items</h3><details><summary>${items.length} older item${items.length === 1 ? '' : 's'} from earlier shifts</summary>${fullGroup(items, needLine)}</details>` : ''),
  ].join('') || '<p>Nothing needs a human tonight.</p>';
  const fixedHtml = section.fixed.length ? `<ul>${entries(section.fixed, (item) => `${titleOf(item)} — ${item.file ?? 'unknown'}:${getLine(item)} — ${getGate(item).url ?? `PR #${getGate(item).number ?? 'unknown'}`} — SonarQube gate: passed`)}</ul>` : `<p>${escapeHtml(section.fixedText)}</p>`;
  const failedHtml = section.failed.length ? `<ul>${entries(section.failed, (item) => `${titleOf(item)} — ${item.failureReason}${item.willRetry ? ' — will be retried next shift' : ''}`)}</ul>` : `<p>No failures tonight.</p>`;
  const tiles = [['Fixed', section.fixed.length], ['Needs you', section.needs.length], ['Failed', section.failed.length], ['Tirion runs', section.tirionRuns], ['Hours on patrol', section.hours]].map(([label, value]) => `<div><b>${escapeHtml(value)}</b><span>${label}</span></div>`).join('');
  const audio = voiceFilename ? `<audio controls src="${escapeHtml(voiceFilename)}"></audio>` : '';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Lantern shift report ${escapeHtml(section.shiftId)}</title><style>*{box-sizing:border-box}body{margin:0;background:#10151d;color:#e8edf5;font:16px/1.6 system-ui,sans-serif}main{max-width:900px;margin:auto;padding:1rem}h1,h2{color:#f6bb53}h3{color:#9fc9ff}section,header{background:#19222e;border:1px solid #293747;border-radius:12px;padding:1rem;margin:1rem 0}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:.6rem}.tiles div{background:#19222e;padding:.8rem;border-radius:10px}.tiles b,.tiles span{display:block}a{color:#9fc9ff}summary{cursor:pointer}</style><main><h1>Lantern shift report ${escapeHtml(section.shiftId)}</h1><div class="tiles">${tiles}</div><section><h2>Handover</h2>${section.handover.map((line) => `<p>${linkText(line)}</p>`).join('')}${audio}</section><section><h2>🩹 What went wrong</h2><ul>${section.wentWrong.map((line) => `<li>${linkText(line)}</li>`).join('')}</ul></section><section><h2>✅ Fixed</h2>${fixedHtml}</section><section><h2>⚠️ Needs you</h2>${needsGroups}</section><section><h2>❌ Failed</h2>${failedHtml}</section><section><details><summary>Patrol log</summary><ul>${section.lines.map((line) => `<li>${linkText(line)}</li>`).join('')}</ul></details></section></main></html>`;
}

export function templateEvent(event, byFp) {
  const entry = byFp.get(event.fingerprint) ?? {};
  const time = formatTime(event.timestamp);
  if (event.event === 'scanner-error') return `${time}  ⚠️ ${safe(event.data?.tool ?? 'scanner')} scanner had trouble: ${firstLine(event.data?.message) || 'unknown error'}.`;
  const outcome = event.data ?? {};
  if (['opened', 'pr-opened'].includes(outcome.status)) return `${time}  Heard footsteps in ${safe(entry.file ?? 'the codebase')}. ${safe(titleOf(entry))}. Gate green → ${safe(outcome.url ?? `PR #${outcome.number ?? 'unknown'}`)}`;
  if (event.event === 'fix' && ['fixed', 'no-change'].includes(outcome.status)) return `${time}  ${safe(titleOf(entry))} in ${safe(entry.file ?? 'the codebase')} was patched; waiting for the gate.`;
  return `${time}  ${safe(titleOf(entry))} in ${safe(entry.file ?? 'the codebase')}: ${safe(outcome.status ?? outcome.step ?? 'event')} — ${safe(firstLine(outcome.reason ?? outcome.message ?? entry.lastFixError) || 'see finding details')}.`;
}

export function needLine(entry) {
  if (entry.tool === 'gitleaks') return `Leaked secret (${entry.ruleId ?? 'gitleaks'}): ${entry.file ?? 'unknown'}:${getLine(entry)} — the key is BURNED, rotate it.`;
  if (/^MAL-/i.test(String(entry.ruleId ?? '')) || String(entry.severity).toUpperCase() === 'MALICIOUS') return `${entry.ruleId ?? 'Malicious package'} ${entry.package ?? titleOf(entry)} — remove it, do not bump.`;
  if (/major-version/i.test(getDecision(entry)?.reason ?? '')) {
    const count = entry.vulnerabilityCount ?? entry.count ?? 1;
    return `${entry.package ?? titleOf(entry)} — ${count} ${count === 1 ? 'vulnerability' : 'vulnerabilities'} (major-version upgrade requires human review).`;
  }
  const reason = getDecision(entry)?.reason;
  return `${titleOf(entry)} — ${entry.file ?? (entry.package ?? 'unknown')}:${getLine(entry)}${reason ? ` — ${firstLine(reason)}` : ''}`;
}

function formatNeeds(groups, shiftId) {
  return Object.entries(groups).map(([name, items]) => {
    if (!items.length) return null;
    const shown = items.slice(0, 5).map(needLine);
    if (items.length > 5) shown.push(`+${items.length - 5} more (full list in reports/${encodeURIComponent(shiftId)}.html)`);
    return `### ${name}\n${shown.map((line) => `- ${line}`).join('\n')}`;
  }).filter(Boolean).join('\n\n') || 'Nothing needs a human tonight.';
}
function waitingSummary({ count, items = [] }) {
  const shown = items.slice(0, 5).map((item) => safe(item.package ?? item.file ?? item.ruleId ?? item.fingerprint));
  if (count > 5) shown.push(`+${count - 5} more`);
  const subject = count === 1 ? 'finding waits' : 'findings wait';
  return `${count} auto-fix ${subject} for the next shift${shown.length ? `: ${shown.join(', ')}` : ''}`;
}

function queueNotice(events, waiting) {
  const cap = events.find((event) => event.event === 'cap-reached');
  if (!cap) return waiting?.count > 0 ? [`${waitingSummary(waiting)}.`] : [];
  const reached = `Hit the cap of ${cap.data?.maxRuns ?? '?'} Tirion runs at ${formatTime(cap.timestamp)}`;
  return [waiting ? `${reached}; ${waitingSummary(waiting)}.` : `${reached}.`];
}

function buildWhatWentWrong(events, entries, command, failed, dependency) {
  const lines = [];
  const byFp = new Map(entries.map((entry) => [entry.fingerprint, entry]));
  const coveredGroups = new Map();
  for (const entry of entries.filter((item) => item.status === 'covered')) {
    const gate = getGate(entry); const key = `${gate?.coveredBy ?? ''}|${gate?.url ?? ''}`;
    coveredGroups.set(key, (coveredGroups.get(key) ?? 0) + 1);
  }
  const emitted = new Set(); let lastEvent = null; let restart = null;
  let shiftCount = 0;
  for (const event of events) {
    if (['shift-start', 'shift-resume'].includes(event.event)) { shiftCount++; if (shiftCount > 1) restart = { stoppedAt: lastEvent?.timestamp, event }; }
    else if (event.event === 'resume' && restart) {
      const match = /at step=(\w+)/.exec(event.data?.message ?? '');
      if (restart.stoppedAt) lines.push(`Lantern was stopped at ${formatTime(restart.stoppedAt)} IST and restarted at ${formatTime(restart.event.timestamp)}; it picked up ${titleOf(byFp.get(event.fingerprint) ?? {})} at step ${match?.[1] ?? 'unknown'} without redoing finished work.`);
      restart = null;
    } else if (event.event === 'finding-error') lines.push(`Finding error${event.data?.step ? ` at ${event.data.step}` : ''}: ${firstLine(event.data?.message ?? event.data?.reason) || 'unknown error'}.`);
    else if (event.event === 'scanner-error') lines.push(`Scanner error: ${firstLine(event.data?.message) || 'unknown error'}.`);
    else if (event.event === 'covered') {
      const entry = byFp.get(event.fingerprint); const gate = getGate(entry ?? {}); const key = `${gate?.coveredBy ?? ''}|${gate?.url ?? ''}`;
      if (!emitted.has(key) && coveredGroups.has(key)) { emitted.add(key); const pr = /\/pull\/(\d+)/.exec(gate?.url ?? ''); lines.push(`PR #${pr?.[1] ?? '?'} also fixes ${coveredGroups.get(key)} findings on the same lines (one Sonar finding per line).`); }
    } else if (event.event === 'gate' && ['failed', 'gate-failed'].includes(event.data?.status)) lines.push(`Gate failed; sent ${titleOf(byFp.get(event.fingerprint) ?? {})} back to Tirion.`);
    lastEvent = event;
  }
  if (failed.length) lines.push(`${failed.length} unresolved fix${failed.length === 1 ? '' : 'es'}: ${failed.map((entry) => entry.package ?? titleOf(entry)).join(', ')}.`);
  lines.push(`Dependency gate: ${dependency.verified} verified, ${dependency.blocked.length} blocked.`, ...dependency.blocked, ...dependency.introduced);
  lines.push(command ? `Configured target test command: ${command}.` : "No target test suite was configured; the gate checks changed JavaScript syntax and waits for SonarQube.");
  return lines;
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
function durationText(start, end) {
  if (!start || !end || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end))) return 'unknown';
  const minutes = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60000));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const safe = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
