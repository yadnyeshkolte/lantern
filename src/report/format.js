import { escapeHtml, firstLine, formatTime, getDecision, getGate, getLine, getStatus, titleOf } from './shared.js';

export function buildSections({ shiftId, startedAt, endedAt, reportDate, entries, olderNeedsHuman = [], events, patrolLines, targetTestCommand = '', tirionRuns }) {
  const byFp = new Map(entries.map((entry) => [entry.fingerprint, entry]));
  const gateEvents = events.filter((event) => ['fix', 'gate', 'scanner-error'].includes(event.event));
  const lines = patrolLines ?? gateEvents.map((event) => templateEvent(event, byFp));
  const shiftGateFingerprints = new Set(events.filter((event) => event.event === 'gate' && event.data?.number && ['opened', 'pr-opened'].includes(event.data?.status)).map((event) => event.fingerprint));
  const fixed = entries.filter((entry) => shiftGateFingerprints.has(entry.fingerprint));
  const earlierWaiting = entries.filter((entry) => ['opened', 'pr-opened'].includes(getGate(entry)?.status) && !shiftGateFingerprints.has(entry.fingerprint));
  const failed = failedFromEvents(events, byFp);
  const needs = entries.filter((entry) => getDecision(entry)?.decision === 'needs-human');
  const skipped = entries.filter((entry) => getDecision(entry)?.decision === 'skip');
  const queued = entries.filter((entry) => getDecision(entry)?.decision === 'auto-fix' && !entry.steps?.fix?.result);
  const groups = groupNeeds(needs);
  const olderGroups = groupNeeds(olderNeedsHuman);
  const allGroups = groupNeeds([...needs, ...olderNeedsHuman]);
  const duration = durationText(startedAt, endedAt);
  const summary = `${fixed.length} fix${fixed.length === 1 ? '' : 'es'} ready; ${needs.length} need${needs.length === 1 ? '' : 's'} you.`;
  const hours = durationText(startedAt, endedAt);
  const runs = tirionRuns ?? events.filter((event) => event.event === 'run' || (event.event === 'resume' && /at step=fix\\b/.test(event.data?.message ?? ''))).length;
  const secretCount = allGroups['Leaked secrets'].length;
  const maliciousCount = allGroups['Malicious packages'].length;
  const urgent = [secretCount ? `${secretCount} leaked secret${secretCount === 1 ? '' : 's'} (rotate ${secretCount === 1 ? 'it' : 'them'})` : '', maliciousCount ? `${maliciousCount} malicious package${maliciousCount === 1 ? '' : 's'} (remove ${maliciousCount === 1 ? 'it' : 'them'})` : ''].filter(Boolean).join(', ');
  const patrol = lines.length ? lines.join('\n') : 'No patrol events recorded.';
  const covered = entries.filter((entry) => entry.status === 'covered');
  const wentWrong = buildWhatWentWrong(events, entries, targetTestCommand, queued.length, failed);
  const problems = wentWrong.filter((line) => !line.startsWith('Target test command') && !line.startsWith('Fixes were syntax'));
  const lastPatrol = [...events].reverse().find((event) => event.event === 'patrol');
  const patrolSummary = lastPatrol ? `${lastPatrol.data?.findings ?? 0} findings on patrol (${lastPatrol.data?.queue ?? 0} auto-fixable)` : `${entries.length} findings checked`;
  const handover = [`🏮 Good morning. ${hours} on patrol, ${patrolSummary}, ${runs} Tirion runs.`, fixed.length ? `✅ ${fixed.length} fix${fixed.length === 1 ? '' : 'es'} ready for review; each passed the SonarQube gate.` : '', earlierWaiting.length ? `Still waiting for review from earlier shifts: ${earlierWaiting.map((entry) => `#${getGate(entry)?.number ?? 'unknown'}`).join(', ')}` : '', problems.length ? `❌ What went wrong: ${problems.join(' ')}` : '', needs.length ? `👉 ${needs.length} item${needs.length === 1 ? '' : 's'} need${needs.length === 1 ? 's' : ''} a human; the full list is below.` : olderNeedsHuman.length ? `👉 Nothing new needs you tonight; ${olderNeedsHuman.length} older items from earlier shifts still do.` : '', urgent ? `⚠️ Most urgent: ${urgent}.` : ''].filter(Boolean);
  if (handover.length > 5 && earlierWaiting.length) {
    handover.splice(handover.indexOf(handover.find((line) => line.startsWith('Still waiting for review'))), 1);
  }
  handover.splice(5);
  const header = handover.join('\n');
  const fixedText = fixed.length ? fixed.map((entry) => {
    const gate = getGate(entry);
    const also = covered.filter((item) => item.steps?.gate?.result?.coveredBy === entry.fingerprint);
    return `- ${titleOf(entry)} — ${entry.file ?? 'unknown'}:${getLine(entry)} — ${gate.url ?? `PR #${gate.number ?? 'unknown'}`} — SonarQube gate: passed${also.length ? `\n  also covers ${also.length} finding${also.length === 1 ? '' : 's'}: ${also.map((item) => `${titleOf(item)} (${item.file ?? 'unknown'}:${getLine(item)})`).join(', ')}` : ''}`;
  }).join('\n') : 'No fixes passed the SonarQube gate tonight.';
  const waitingText = earlierWaiting.length ? `\n\nStill waiting for review from earlier shifts: ${earlierWaiting.map((entry) => `#${getGate(entry)?.number ?? 'unknown'}`).join(', ')}` : '';
  const needsText = needs.length ? formatNeeds(groups, reportDate) : olderNeedsHuman.length ? `Nothing new needs you tonight; ${olderNeedsHuman.length} older items from earlier shifts still do.\n\n${formatNeeds(olderGroups, reportDate)}` : formatNeeds(groups, reportDate);
  const failedText = failed.length ? failed.map((entry) => `- ${titleOf(entry)} — ${entry.failureReason}${entry.willRetry ? ' — will be retried next shift' : ''}`).join('\n') : 'No failures tonight.';
  const stats = `Patrolled ${duration} · ${patrolSummary} · ${fixed.length} fixed · ${needs.length} for you${olderNeedsHuman.length ? ` (${olderNeedsHuman.length} older)` : ''} · ${failed.length} failed · ${skipped.length} skipped · ${queued.length} queued for the next shift · ${covered.length} covered`;
  return { shiftId, header, handover, summary, patrol, fixedText, waitingText, needsText, failedText, stats, fixed, earlierWaiting, covered, needs, olderNeedsHuman, failed, skipped, queued, groups, olderGroups, lines, wentWrong, hours, tirionRuns: runs };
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

function failedFromEvents(events, byFp) {
  const latest = new Map();
  for (const event of events) {
    if (!event.fingerprint || !['fix', 'gate'].includes(event.event)) continue;
    const status = event.data?.status;
    if (status === 'failed' || status === 'gate-failed') latest.set(event.fingerprint, event);
    else if (['fixed', 'no-change', 'opened', 'pr-opened'].includes(status)) latest.delete(event.fingerprint);
  }
  return [...latest].map(([fingerprint, event]) => {
    const entry = byFp.get(fingerprint) ?? {};
    const code = Number(event.data?.exitCode);
    const stderr = String(event.data?.stderr ?? '');
    const denied = /^permission: shell, (.+?), denied\b.*$/m.exec(stderr);
    const cancelled = /^tirion: cancelled after (.+?)(?:,|$)/m.exec(stderr);
    const error = /^error: (.+)$/m.exec(stderr);
    const reason = denied ? `Tirion's headless permission mode blocked \`${denied[1]}\``
      : cancelled ? `Tirion was stopped after ${cancelled[1]} (time limit)`
        : code === 143 ? 'Tirion was stopped (time limit)'
          : error ? error[1].trim()
            : `Tirion exited with code ${event.data?.exitCode ?? '?'}`;
    return { ...entry, fingerprint, failureReason: reason, willRetry: getDecision(entry)?.decision === 'auto-fix' && !['gave-up', 'failed'].includes(getStatus(entry)) };
  });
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

function formatNeeds(groups, reportDate) {
  return Object.entries(groups).map(([name, items]) => {
    if (!items.length) return null;
    const shown = items.slice(0, 5).map(needLine);
    if (items.length > 5) shown.push(`+${items.length - 5} more (full list in reports/${reportDate}.html)`);
    return `### ${name}\n${shown.map((line) => `- ${line}`).join('\n')}`;
  }).filter(Boolean).join('\n\n') || 'Nothing needs a human tonight.';
}
function buildWhatWentWrong(events, entries, command, queuedCount, failed) {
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
    } else if (event.event === 'finding-error') lines.push(`Finding error: ${firstLine(event.data?.message ?? event.data?.reason) || 'unknown error'}.`);
    else if (event.event === 'scanner-error') lines.push(`Scanner error: ${firstLine(event.data?.message) || 'unknown error'}.`);
    else if (event.event === 'cap-reached' && !lines.some((line) => line.startsWith('Hit the cap'))) lines.push(`Hit the cap of ${event.data?.maxRuns ?? '?'} Tirion runs at ${formatTime(event.timestamp)}; ${queuedCount} auto-fix findings wait for the next shift.`);
    else if (event.event === 'covered') {
      const entry = byFp.get(event.fingerprint); const gate = getGate(entry ?? {}); const key = `${gate?.coveredBy ?? ''}|${gate?.url ?? ''}`;
      if (!emitted.has(key) && coveredGroups.has(key)) { emitted.add(key); const pr = /\/pull\/(\d+)/.exec(gate?.url ?? ''); lines.push(`PR #${pr?.[1] ?? '?'} also fixes ${coveredGroups.get(key)} findings on the same lines (one Sonar finding per line).`); }
    } else if (event.event === 'gate' && ['failed', 'gate-failed'].includes(event.data?.status)) lines.push(`Gate failed; sent ${titleOf(byFp.get(event.fingerprint) ?? {})} back to Tirion.`);
    lastEvent = event;
  }
  if (failed.length) lines.push(`${failed.length} Tirion fix${failed.length === 1 ? '' : 'es'} failed: ${failed.map((entry) => entry.package ?? titleOf(entry)).join(', ')}.`);
  lines.push(command ? `Target test command ran: ${command}.` : "Fixes were syntax-checked (node --check) and checked by SonarQube; the target's own test suite was not run.");
  if (!lines.some((line) => !line.startsWith('Target test command') && !line.startsWith('Fixes were syntax'))) lines.unshift('Nothing else went wrong tonight.');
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
