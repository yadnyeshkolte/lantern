import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentWorkflowRunner, OmegaRuntime, defineTool } from '@future-agi/omega-core';
import { fixFinding, worktreeFor } from './agents/fixer.js';
import { gatekeep } from './agents/gatekeeper.js';
import { isStepDone, list, reopenStep, upsertFinding } from './ledger.js';

const defaultCheckpointRoot = fileURLToPath(new URL('../state/checkpoints/', import.meta.url));
const retryGateStatuses = ['gate-failed', 'tests-failed'];

export function needsGateRepair(entry) {
  return retryGateStatuses.includes(entry?.lastGateStatus ?? entry?.steps?.gate?.result?.status)
    || (entry?.lastGateStatus === undefined && entry?.gateAttempts > 0 && entry.steps?.fix?.done === false);
}

export async function inspectCheckpoint(fp, { checkpointRoot = defaultCheckpointRoot } = {}) {
  try {
    const checkpoint = JSON.parse(await readFile(join(resolve(checkpointRoot), `${fp}.json`), 'utf8'));
    const nodes = ['input', 'fix', 'gate', 'record', 'final'];
    const completed = new Set(checkpoint.completedNodeIds ?? []);
    return { phase: checkpoint.phase, nextNode: nodes.find((node) => !completed.has(node)) ?? null };
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function runOrResume(finding, {
  repoDir, baseBranch, fix = fixFinding, gate = gatekeep, log = async () => {},
  checkpointRoot = defaultCheckpointRoot, worktreeRoot, retry = false,
} = {}) {
  const fingerprint = finding.fingerprint;
  if (!fingerprint) throw new Error('Finding must have a fingerprint');
  const checkpointPath = join(resolve(checkpointRoot), `${fingerprint}.json`);
  let checkpoint;
  try { checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const existing = (await list()).find((entry) => entry.fingerprint === fingerprint);
  if (checkpoint?.phase === 'finished') {
    if (['pr-opened', 'gave-up'].includes(existing?.status)) return { status: 'skipped', fingerprint };
    await unlink(checkpointPath);
    checkpoint = undefined;
  }

  let fixResult = checkpoint?.state?.nodes?.fix;
  let gateResult = checkpoint?.state?.nodes?.gate;
  if (retry || (!checkpoint && needsGateRepair(existing))) {
    fixResult = undefined;
    if (existing?.steps?.fix) await reopenStep(fingerprint, 'fix');
    if (existing?.steps?.gate) await reopenStep(fingerprint, 'gate');
  } else if (!fixResult && await isStepDone(fingerprint, 'fix')) fixResult = existing?.steps?.fix?.result;
  let fixInvoked = false;
  const runtime = new OmegaRuntime();
  for (const [name, execute] of [
    ['fix', async () => {
      if (fixResult) return fixResult;
      fixInvoked = true;
      fixResult = await fix(finding, { repoDir, baseBranch, log, worktreeRoot });
      return fixResult;
    }],
    ['gate', async () => {
      if (['failed', 'retry-later', 'no-change', 'gave-up'].includes(fixResult?.status)) {
        gateResult = { status: fixResult.status };
        return gateResult;
      }
      gateResult = await gate(finding, { worktree: worktreeFor(fingerprint, worktreeRoot), baseBranch, log });
      if (retryGateStatuses.includes(gateResult?.status)) {
        await reopenStep(fingerprint, 'fix');
        await reopenStep(fingerprint, 'gate');
      }
      return gateResult;
    }],
    ['record', async () => {
      const status = ['no-change', 'gave-up'].includes(fixResult?.status) ? fixResult.status
        : gateResult?.status === 'opened' ? 'pr-opened'
          : gateResult?.status === 'gave-up' ? 'gave-up' : 'pending';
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
  const result = await (checkpoint ? runner.resume(workflow, input, { checkpoint }) : runner.run(workflow, input));
  return { ...result, tirionStarted: fixInvoked && fixResult?.tirionStarted !== false && fixResult?.status !== 'skipped' };
}

export default runOrResume;
