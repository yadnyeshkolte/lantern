import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import '../src/config.js';
import { archiveCheckpoint } from '../src/checkpoints.js';
import { list, resetForRequeue, stateDirectory } from '../src/ledger.js';
import { withStateLock } from '../src/state-lock.js';

function resolveFingerprint(prefix, entries) {
  if (!/^(?:[a-f\d]{8}|[a-f\d]{16})$/i.test(prefix)) throw new Error(`Expected an 8- or 16-character fingerprint: ${prefix}`);
  const matches = entries.filter(({ fingerprint }) => fingerprint.startsWith(prefix.toLowerCase()));
  if (!matches.length) throw new Error(`Unknown fingerprint: ${prefix}`);
  if (matches.length > 1) throw new Error(`Ambiguous fingerprint: ${prefix}; use all 16 characters`);
  return matches[0].fingerprint;
}

async function requeue(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { reason: { type: 'string' } } });
  const reason = values.reason?.trim();
  if (!reason || !positionals.length) throw new Error('Usage: npm run requeue -- --reason "<why>" <fp> [<fp>...]');
  process.chdir(fileURLToPath(new URL('..', import.meta.url)));
  const root = stateDirectory();
  await withStateLock(root, async () => {
    const entries = await list();
    const fingerprints = new Set(positionals.map((prefix) => resolveFingerprint(prefix, entries)));
    for (const fp of fingerprints) {
      const archived = await archiveCheckpoint(join(root, 'checkpoints'), fp);
      const reset = await resetForRequeue(fp, reason);
      console.log(`${fp}: ${archived || reset ? 'requeued' : 'already requeued'}`);
    }
  });
}

requeue(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
