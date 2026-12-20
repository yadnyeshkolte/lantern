import { appendFile } from 'node:fs/promises';
import { runOrResume } from '../../src/workflow.js';

const { finding, checkpointRoot, callsPath } = JSON.parse(process.argv[2]);
await runOrResume(finding, {
  checkpointRoot,
  fix: async () => {
    await appendFile(callsPath, 'fix\n');
    await new Promise(() => {});
  },
  gate: async () => ({ status: 'opened' }),
});
