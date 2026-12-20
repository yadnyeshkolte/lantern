export const firstLine = (value) => String(value ?? '').trim().split(/\r?\n/, 1)[0];
export const titleOf = (entry) => entry.title ?? entry.ruleId ?? 'Finding';
export const getLine = (entry) => entry.line ?? entry.normalizedLine ?? 'unknown';
export const getDecision = (entry) => entry.steps?.triage?.result ?? entry.triage ?? null;
export const getGate = (entry) => entry.steps?.gate?.result ?? null;
export const getStatus = (entry) => entry.steps?.fix?.result?.status ?? entry.status ?? '';
export const isFailed = (entry) => ['gave-up', 'failed', 'retry-later', 'tests-failed', 'gate-failed'].includes(getStatus(entry)) || ['gave-up', 'failed', 'retry-later', 'tests-failed', 'gate-failed'].includes(getGate(entry)?.status);
export function formatTime(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
