import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { OmegaRuntime } from '@future-agi/omega-core';
import { functionModel, createLiveModel } from '@future-agi/omega-core/testing';
import { list } from '../ledger.js';
import { createRunLog } from '../log.js';
import { config as defaultConfig } from '../config.js';
import { buildSections, renderHtml, renderMarkdown, templateEvent } from './format.js';
import { formatTime } from './shared.js';

const execFileAsync = promisify(execFile);
const defaultExec = async (cmd, args) => {
  try { const result = await execFileAsync(cmd, args, { maxBuffer: 4 * 1024 * 1024 }); return { stdout: result.stdout, stderr: result.stderr, code: 0 }; }
  catch (error) { return { stdout: error.stdout ?? '', stderr: error.stderr ?? error.message, code: error.code ?? 1 }; }
};
const defaultReportsDir = fileURLToPath(new URL('../../reports/', import.meta.url));
const defaultStateDir = fileURLToPath(new URL('../../state/reports/', import.meta.url));

export async function writeMorningReport({ shiftId, startedAt, endedAt, publish = true, exec = defaultExec, fetch: fetchImpl = globalThis.fetch, model, log = createRunLog(shiftId), now = new Date(), reportsDir = defaultReportsDir, stateDir = defaultStateDir, entries, events } = {}) {
  if (!shiftId) throw new Error('shiftId is required');
  const ledger = entries ?? await list();
  const runEvents = events ?? await readEvents(shiftId);
  const shiftStart = startedAt ?? inferBoundary(runEvents, ledger, 'start') ?? now;
  const shiftEnd = endedAt ?? inferBoundary(runEvents, ledger, 'end') ?? now;
  const included = ledger.filter((entry) => inShift(entry, runEvents, shiftStart, shiftEnd));
  const relevantEvents = runEvents.filter((event) => ['fix', 'gate', 'scanner-error'].includes(event.event));
  const byFp = new Map(included.map((entry) => [entry.fingerprint, entry]));
  let templates = relevantEvents.map((event) => templateEvent(event, byFp));
  if (!templates.length) {
    templates = included.flatMap((entry) => ['fix', 'gate'].flatMap((name) => {
      const step = entry.steps?.[name];
      if (!step?.result || !step.completedAt) return [];
      return [templateEvent({ event: name, timestamp: step.completedAt, fingerprint: entry.fingerprint, data: step.result }, byFp)];
    }));
  }
  const phrased = await phraseLines(templates, model);
  if (phrased.fallback) {
    await log({ event: 'clerk-fallback', agent: 'clerk', data: { reason: 'invalid patrol-log model output' } });
  }
  const sections = buildSections({ shiftId, startedAt: shiftStart, endedAt: shiftEnd, entries: included, events: relevantEvents, patrolLines: phrased.lines });
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  await mkdir(reportsDir, { recursive: true });
  const markdownPath = join(reportsDir, `${date}.md`);
  const htmlPath = join(reportsDir, `${date}.html`);
  await writeFile(markdownPath, renderMarkdown(sections), 'utf8');
  await writeFile(htmlPath, renderHtml(sections), 'utf8');
  let issueUrl;
  if (publish) {
    issueUrl = await publishIssue({ shiftId, markdownPath, exec, stateDir });
    const webhook = process.env.DISCORD_WEBHOOK_URL;
    if (webhook) {
      const content = renderMarkdown(sections).slice(0, 1900);
      const response = await fetchImpl(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) });
      if (!response.ok) throw new Error(`Discord webhook failed: HTTP ${response.status}`);
    }
  }
  return { markdownPath, htmlPath, issueUrl };
}

async function readEvents(shiftId) {
  try {
    const content = await readFile(new URL(`../../runs/${encodeURIComponent(shiftId)}.jsonl`, import.meta.url), 'utf8');
    return content.split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
function inShift(entry, events, start, end) {
  const bounds = [Date.parse(start), Date.parse(end)];
  const timestamps = events.filter((event) => event.fingerprint === entry.fingerprint).map((event) => Date.parse(event.timestamp)).filter(Number.isFinite);
  if (!timestamps.length) timestamps.push(...Object.values(entry.steps ?? {}).map((step) => Date.parse(step.completedAt)).filter(Number.isFinite));
  if (!timestamps.length) return false;
  return timestamps.some((timestamp) => timestamp >= bounds[0] && timestamp <= bounds[1]);
}
function inferBoundary(events, entries, side) {
  const values = [...events.map((event) => Date.parse(event.timestamp)), ...entries.flatMap((entry) => Object.values(entry.steps ?? {}).map((step) => Date.parse(step.completedAt)))].filter(Number.isFinite);
  if (!values.length) return null;
  return new Date(side === 'start' ? Math.min(...values) : Math.max(...values));
}
async function phraseLines(lines, model) {
  if (!lines.length) return { lines: [], fallback: false };
  const selected = model ?? (process.env.OMEGA_LIVE_MODEL ? createLiveModel(process.env.OMEGA_LIVE_MODEL) : functionModel({ id: 'clerk-template', respond: (request) => request.messages.at(-1).content }));
  try {
    const runtime = new OmegaRuntime();
    runtime.providers.register(selected);
    const output = await runtime.run({ id: 'clerk', name: 'Night Clerk', instructions: 'Phrase the supplied patrol log lines in a concise night-guard voice. Return exactly one line per input, preserving every URL and file path verbatim. Do not add facts or reveal secrets. Return only a JSON array of strings.', model: selected.id }, { input: JSON.stringify(lines) });
    const parsed = JSON.parse(output.content);
    if (!Array.isArray(parsed) || parsed.length !== lines.length || parsed.some((line, index) => typeof line !== 'string' || (urlOrPath(lines[index]) && !line.includes(urlOrPath(lines[index]))))) throw new Error('Invalid patrol line output');
    return { lines: parsed, fallback: false };
  } catch {
    return { lines, fallback: Boolean(model || process.env.OMEGA_LIVE_MODEL) };
  }
}
function urlOrPath(line) { return line.split(/\s+/).find((token) => /^https?:\/\//.test(token) || token.includes('/')) ?? ''; }
async function publishIssue({ shiftId, markdownPath, exec, stateDir }) {
  const repo = process.env.REPORT_REPO || defaultConfig.REPORT_REPO;
  const statePath = join(stateDir, `${shiftId}.json`);
  let issueNumber;
  try {
    const saved = JSON.parse(await readFile(statePath, 'utf8'));
    if (Number.isInteger(saved.issueNumber)) issueNumber = saved.issueNumber;
  } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  if (!issueNumber) {
    const listed = await exec('gh', ['issue', 'list', '--repo', repo, '--label', 'morning-report', '--state', 'all', '--limit', '200', '--json', 'number,title,state']);
    if (listed.code !== 0) throw new Error(`gh issue list failed: ${listed.stderr || listed.stdout}`);
    const matches = JSON.parse(listed.stdout || '[]').filter((issue) => issue.title.includes(shiftId));
    matches.sort((a, b) => Number(b.state === 'OPEN') - Number(a.state === 'OPEN') || a.number - b.number);
    issueNumber = matches[0]?.number;
  }
  if (issueNumber) {
    const edited = await exec('gh', ['issue', 'edit', String(issueNumber), '--repo', repo, '--body-file', markdownPath]);
    if (edited.code !== 0) throw new Error(`gh issue edit failed: ${edited.stderr || edited.stdout}`);
    await saveIssueNumber(stateDir, statePath, issueNumber);
    return `https://github.com/${repo}/issues/${issueNumber}`;
  }
  const created = await exec('gh', ['issue', 'create', '--repo', repo, '--title', `🏮 Lantern shift report ${shiftId}`, '--label', 'morning-report', '--body-file', markdownPath]);
  if (created.code !== 0) throw new Error(`gh issue create failed: ${created.stderr || created.stdout}`);
  const url = created.stdout.trim().split('\n').at(-1);
  const match = url.match(/\/issues\/(\d+)(?:$|[?#])/);
  if (match) await saveIssueNumber(stateDir, statePath, Number(match[1]));
  return url;
}
async function saveIssueNumber(stateDir, statePath, issueNumber) {
  await mkdir(stateDir, { recursive: true });
  const tempPath = `${statePath}.tmp`;
  await writeFile(tempPath, `${JSON.stringify({ issueNumber })}\n`, 'utf8');
  await rename(tempPath, statePath);
}

export { formatTime };
export default writeMorningReport;
