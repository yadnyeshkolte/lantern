import { appendFile } from 'node:fs/promises';
import { runOrResume } from '../../src/workflow.js';

const { finding, checkpointRoot, callsPath, stopAt = 'fix' } = JSON.parse(process.argv[2]);
await runOrResume(finding, {
  checkpointRoot,
  fix: async () => {
    await appendFile(callsPath, 'fix\n');
    if (stopAt === 'fix') await new Promise(() => setInterval(() => {}, 60_000));
    return { status: 'fixed' };
  },
  gate: async () => {
    await appendFile(callsPath, 'gate\n');
    if (stopAt === 'gate') await new Promise(() => setInterval(() => {}, 60_000));
    return { status: 'opened' };
  },
});
