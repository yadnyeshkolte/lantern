import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentWorkflowRunner, OmegaRuntime, defineTool } from '@future-agi/omega-core';
import { fixFinding } from './agents/fixer.js';
import { gatekeep } from './agents/gatekeeper.js';
import { upsertFinding } from './ledger.js';

const defaultCheckpointRoot = fileURLToPath(new URL('../state/checkpoints/', import.meta.url));

export async function runOrResume(finding, {
  repoDir, baseBranch, fix = fixFinding, gate = gatekeep, log = async () => {},
  checkpointRoot = defaultCheckpointRoot,
} = {}) {
  const fingerprint = finding.fingerprint;
  if (!fingerprint) throw new Error('Finding must have a fingerprint');
  const checkpointPath = join(resolve(checkpointRoot), `${fingerprint}.json`);
  let checkpoint;
  try { checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (checkpoint?.phase === 'finished') return { status: 'skipped', fingerprint };

  let fixResult;
  let gateResult;
  const runtime = new OmegaRuntime();
  for (const [name, execute] of [
    ['fix', async () => { fixResult = await fix(finding, { repoDir, baseBranch, log }); return fixResult; }],
    ['gate', async () => {
      if (fixResult?.status === 'skipped') fixResult = { ...fixResult, worktree: finding.worktree };
      gateResult = await gate(finding, { worktree: fixResult?.worktree ?? finding.worktree, baseBranch, log });
      return gateResult;
    }],
    ['record', async () => {
      const status = gateResult?.status === 'opened' ? 'pr-opened'
        : gateResult?.status === 'gave-up' || fixResult?.status === 'gave-up' ? 'gave-up' : 'pending';
      const result = { status, prUrl: gateResult?.url ?? null };
      await upsertFinding({ ...finding, ...result });
      return result;
    }],
  ]) {
    runtime.tools.register(defineTool({ name, description: `Run Lantern ${name} step`, inputSchema: { type: 'object' }, execute }));
  }
  const workflow = {
    id: `finding-${fingerprint}`, name: `Finding ${fingerprint}`,
    nodes: [
      { id: 'input', kind: 'input' },
      { id: 'fix', kind: 'tool', config: { tool: 'fix' } },
      { id: 'gate', kind: 'tool', config: { tool: 'gate' } },
      { id: 'record', kind: 'tool', config: { tool: 'record' } },
      { id: 'final', kind: 'output' },
    ],
    edges: ['input:fix', 'fix:gate', 'gate:record', 'record:final'].map((edge, i) => {
      const [source, target] = edge.split(':'); return { id: `e${i + 1}`, source, target };
    }),
  };
  const save = async (value) => {
    await mkdir(dirname(checkpointPath), { recursive: true });
    const temporary = `${checkpointPath}.tmp`;
    await writeFile(temporary, `${JSON.stringify(value)}\n`, 'utf8');
    await rename(temporary, checkpointPath);
  };
  const runner = new AgentWorkflowRunner({ runtime, onCheckpoint: save });
  const input = { input: { fingerprint } };
  return checkpoint ? runner.resume(workflow, input, { checkpoint }) : runner.run(workflow, input);
}

export default runOrResume;
