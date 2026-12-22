import { join } from 'node:path';
import { archiveCheckpoint } from './checkpoints.js';
import { list } from './ledger.js';
import { inspectCheckpoint, needsGateRepair } from './workflow.js';

async function planFinding(fp, checkpointRoot) {
  const prior = (await list()).find((item) => item.fingerprint === fp);
  const checkpoint = await inspectCheckpoint(fp, { checkpointRoot });
  const fix = prior?.steps?.fix;
  const gate = prior?.steps?.gate;
  const fixStatus = fix?.result?.status;
  const repairGate = needsGateRepair(prior);
  const failedFix = ['failed', 'retry-later'].includes(fixStatus)
    || (checkpoint?.phase === 'failed' && ['input', 'fix'].includes(checkpoint.nextNode));
  const finishing = ['record', 'final'].includes(checkpoint?.nextNode);
  if (gate?.done && !finishing && !failedFix && (!repairGate || gate.result?.status === 'gave-up')) {
    return { skip: prior.status === 'covered' ? 'covered' : 'done' };
  }
  const fixAttempts = prior?.fixAttempts ?? 0;
  if (failedFix && fixAttempts >= 2) return { skip: 'gave-up' };
  if (fix?.done && !finishing && ['no-change', 'gave-up'].includes(fixStatus)) return { skip: fixStatus };

  const finished = checkpoint?.phase === 'finished';
  const retry = failedFix || (repairGate && (!checkpoint || finished));
  const resume = checkpoint && !finished && !retry;
  const step = resume ? checkpoint.nextNode : retry || !fix?.done ? 'fix' : 'gate';
  const attempts = Math.max(fixAttempts, repairGate ? prior.gateAttempts ?? 0 : 0);
  return { checkpoint, retry, resume, step, attempts, runsFix: retry || (step === 'input' || step === 'fix') && !fix?.done };
}

async function runFinding(finding, plan, { checkpointRoot, worktreeRoot, dir, baseBranch, runOrResume, log }) {
  const fp = finding.fingerprint;
  if (plan.retry && plan.checkpoint) await archiveCheckpoint(checkpointRoot, fp);
  const { step, resume, retry, attempts } = plan;
  await log({ event: resume || step === 'gate' ? 'resume' : 'run', fingerprint: fp, data: resume || step === 'gate'
    ? { message: `resume fp=${fp} at step=${step}`, phase: plan.checkpoint?.phase, step, fixPlanned: plan.runsFix }
    : retry ? { retry: attempts + 1 } : {} });
  let result;
  let failure;
  try {
    result = await runOrResume(finding, { repoDir: dir, baseBranch, log, retry, checkpointRoot, worktreeRoot });
    if (result?.status === 'failed' || result?.status === 'refused') {
      const failed = result.steps?.findLast((entry) => entry.status === 'failed');
      failure = { step: failed?.nodeId ?? step, message: failed?.error ?? result.statusReason ?? `Workflow ${result.status}` };
    }
  } catch (error) { failure = { step, message: String(error?.message ?? error) }; }
  if (failure) await log({ event: 'finding-error', level: 'error', fingerprint: fp, data: failure });
  return plan.runsFix && result?.tirionStarted !== false;
}

function patrolBudget(state, maxRuns, maxPerPatrol, log) {
  let patrolRuns = 0;
  const caps = new Set();
  const logOnce = async (event, data) => {
    if (caps.has(event)) return;
    await log({ event, data });
    caps.add(event);
  };
  const patrolCapped = () => patrolRuns >= maxPerPatrol;
  const logPatrolCap = () => logOnce('patrol-cap', { tirionRuns: patrolRuns, maxPerPatrol });
  return {
    async spend() {
      patrolRuns++;
      state.tirionRuns++;
      if (patrolCapped()) await logPatrolCap();
    },
    async reached() {
      const shiftCapped = state.tirionRuns >= maxRuns;
      if (shiftCapped) await logOnce('cap-reached', { tirionRuns: state.tirionRuns, maxRuns });
      if (patrolCapped()) await logPatrolCap();
      return shiftCapped || patrolCapped();
    },
  };
}

async function logWaiting(waiting, log) {
  // A later gate-only run can cover a finding that was held back earlier in the patrol.
  const covered = waiting.length ? new Set((await list({ status: 'covered' })).map((entry) => entry.fingerprint)) : new Set();
  const items = waiting.filter((finding) => !covered.has(finding.fingerprint))
    .map(({ fingerprint, package: pkg, file, ruleId }) => ({ fingerprint, ...(pkg ? { package: pkg } : { file }), ruleId }));
  await log({ event: 'queue-waiting', data: { count: items.length, items } });
}

export async function drainQueue(queue, { stateRoot, state, maxRuns, maxPerPatrol, log, stopping, setActive, save, ...options }) {
  const checkpointRoot = join(stateRoot, 'checkpoints');
  const worktreeRoot = join(stateRoot, 'worktrees');
  const budget = patrolBudget(state, maxRuns, maxPerPatrol, log);
  const waiting = [];
  for (const finding of queue) {
    const fp = finding.fingerprint;
    const plan = await planFinding(fp, checkpointRoot);
    if (plan.skip) {
      await log({ event: 'skip', fingerprint: fp, data: { message: `skip fp=${fp} (${plan.skip})` } });
      continue;
    }
    if (stopping() || (plan.runsFix && await budget.reached())) {
      waiting.push(finding);
      continue;
    }
    setActive(true);
    try {
      if (await runFinding(finding, plan, { ...options, checkpointRoot, worktreeRoot, log })) await budget.spend();
    } finally { setActive(false); }
    await save();
  }
  await logWaiting(waiting, log);
}
