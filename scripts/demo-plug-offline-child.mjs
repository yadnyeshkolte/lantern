import { appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { markStep, reopenStep, upsertFinding } from '../src/ledger.js';
import { createRunLog } from '../src/log.js';
import { runShift } from '../src/shift.js';
import { runOrResume } from '../src/workflow.js';

const [root, shiftId, phase, ...fingerprints] = process.argv.slice(2);
const state = process.env.LANTERN_STATE_DIR;
if (!root || !state || !process.connected) throw new Error('Start this worker through the offline demo');
const checkpointRoot = join(state, 'checkpoints');
const log = createRunLog(shiftId, { directory: join(root, 'runs') });
const findings = fingerprints.map((fingerprint) => ({ fingerprint, tool: 'sonar', severity: 'MAJOR', title: `Offline fixture ${fingerprint}` }));
const sideEffect = (fp, step) => appendFile(join(root, 'effects'), `${fp} ${step}\n`);
const parentGone = () => process.exit(1);
process.once('disconnect', parentGone);

try {
  if (phase === 'repeat') {
    // Negative test: forget one finished finding so the real shift runs both steps again.
    const [fp] = fingerprints;
    await reopenStep(fp, 'fix');
    await reopenStep(fp, 'gate');
    await rm(join(checkpointRoot, `${fp}.json`));
  }
  await runShift({
    shiftId, target: 'offline/fixture', once: true, maxRuns: 3, noPublish: true, log, heartbeatIntervalMs: 60_000,
    exec: async () => {}, // No git or GitHub CLI calls leave this process.
    scout: async () => findings,
    triage: async (items) => {
      for (const item of items) await upsertFinding(item);
      return items.map((item) => ({ ...item, decision: 'auto-fix' }));
    },
    clerk: async () => {}, // Do not even generate a local report.
    runOrResume: (finding, options) => runOrResume(finding, {
      ...options, checkpointRoot, worktreeRoot: join(state, 'worktrees'),
      fix: async ({ fingerprint: fp }) => {
        await sideEffect(fp, 'fix');
        if (phase === 'interrupt' && fp === fingerprints[1]) {
          process.send('inside-fix');
          // IPC keeps this process alive here until the parent sends SIGKILL.
          await new Promise(() => {});
        }
        const result = { status: 'fixed' };
        await markStep(fp, 'fix', result);
        return result;
      },
      gate: async ({ fingerprint: fp }) => {
        await sideEffect(fp, 'gate');
        const result = { status: 'opened', url: `https://example.invalid/pr/${fp}` };
        await markStep(fp, 'gate', result);
        return result;
      },
    }),
  });
} finally {
  process.removeListener('disconnect', parentGone);
  if (process.connected) process.disconnect();
}
