import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export function createRunLog(shiftId) {
  const file = join('runs', `${shiftId}.jsonl`);
  return async function log(event) {
    const entry = {
      timestamp: new Date().toISOString(),
      level: event.level ?? 'info',
      agent: event.agent ?? 'lantern',
      event: event.event,
      fingerprint: event.fingerprint ?? null,
      data: event.data ?? {},
    };
    await mkdir('runs', { recursive: true });
    await appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8');
    const fp = entry.fingerprint ? ` fp=${entry.fingerprint}` : '';
    console.log(`[${entry.level}] ${entry.agent}: ${entry.event}${fp}`);
    return entry;
  };
}
