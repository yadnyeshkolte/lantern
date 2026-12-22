import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from './config.js';
import { createRunLog } from './log.js';
import { scout as defaultScout } from './agents/scout.js';
import { triage as defaultTriage } from './agents/triage.js';
import { runOrResume as defaultRun, inspectCheckpoint, needsGateRepair } from './workflow.js';
import { runPatrol } from './patrol.js';
import { writeMorningReport } from './report/index.js';
import { isStepDone, list as listFindings } from './ledger.js';

const defaultExec = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const istDate = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const reportBoundary = (after, at) => {
  const [hour, minute] = at.split(':').map(Number);
  const [year, month, day] = istDate(after).split('-').map(Number);
  let boundary = new Date(Date.UTC(year, month - 1, day, hour, minute) - 330 * 60000);
  if (boundary <= after) boundary = new Date(boundary.getTime() + 86400000);
  return boundary;
};

export async function runShift(options = {}) {
  process.chdir(root);
  const { hours = 7, target = config.TARGET_REPO, once = false, maxRuns = config.MAX_TIRION_RUNS_PER_SHIFT,
    shiftId = istDate((options.clock ?? (() => new Date()))()), noPublish = false,
    scout = defaultScout, triage = defaultTriage, runOrResume = defaultRun, clerk = writeMorningReport,
    clock = () => new Date(), sleep = sleepDefault, log = createRunLog(shiftId), exec = defaultExec,
    heartbeatIntervalMs = config.HEARTBEAT_MINUTES * 60000 } = options;
  const stateRoot = process.env.LANTERN_STATE_DIR || 'state';
  const statePath = join(stateRoot, 'shifts', `${shiftId}.json`);
  await mkdir(join(stateRoot, 'shifts'), { recursive: true });
  let state;
  try { state = JSON.parse(await readFile(statePath, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const save = async () => { const tmp = `${statePath}.tmp`; await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`); await rename(tmp, statePath); };
  const resumed = Boolean(state);
  if (!state) {
    const startedAt = clock(); const hoursEnd = new Date(startedAt.getTime() + Number(hours) * 3600000);
    const boundary = reportBoundary(startedAt, config.REPORT_AT);
    state = { shiftId, startedAt: startedAt.toISOString(), endsAt: (hoursEnd < boundary ? hoursEnd : boundary).toISOString(), tirionRuns: 0, patrols: 0, reportWritten: false };
    await save();
  }
  await log({ event: resumed ? 'shift-resume' : 'shift-start', data: { shiftId, tirionRuns: state.tirionRuns } });
  let stopping = false; let active = false;
  const stop = () => { stopping = true; };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  const heartbeat = setInterval(() => { void log({ event: 'heartbeat', data: { tirionRuns: state.tirionRuns, patrols: state.patrols, active } }); }, heartbeatIntervalMs);
  heartbeat.unref?.();
  try {
    const dir = join(stateRoot, 'targets', basename(target));
    await mkdir(join(stateRoot, 'targets'), { recursive: true });
    try { await readFile(join(dir, '.git', 'config')); }
    catch {
      await exec('gh', ['repo', 'clone', target, dir]);
    }
    if (state.patrols === 0) await exec('gh', ['repo', 'set-default', target], { cwd: dir });
    let patrolErrorStreak = 0;
    do {
      if (stopping) break;
      let findings = []; let queue = [];
      try {
        if (state.patrols > 0) {
          await exec('git', ['-C', dir, 'fetch', 'origin', '--prune']);
          await exec('git', ['-C', dir, 'checkout', config.TARGET_BRANCH]);
          await exec('git', ['-C', dir, 'merge', '--ff-only', `origin/${config.TARGET_BRANCH}`]);
          await exec('gh', ['repo', 'set-default', target], { cwd: dir });
        }
        const result = await runPatrol({ directory: dir, projectKey: config.SONAR_TARGET_PROJECT_KEY, log, scout, triage });
        findings = result.findings ?? [];
        queue = result.queue ?? [];
        await log({ event: 'patrol', data: { findings: findings.length, queue: queue.length, workflow: 'lantern-patrol' } });
        patrolErrorStreak = 0;
      } catch (error) {
        patrolErrorStreak++;
        const message = String(error?.message ?? error).split(/\\r?\\n/, 1)[0];
        const data = { message };
        if (patrolErrorStreak >= 3) data.streak = patrolErrorStreak;
        await log({ event: 'patrol-error', level: 'error', data });
        await save();
        if (once || stopping || clock() >= new Date(state.endsAt)) break;
        const now = clock(); const next = Math.min(new Date(state.endsAt).getTime(), now.getTime() + config.PATROL_INTERVAL_MINUTES * 60000);
        await sleep(Math.max(0, next - now.getTime()));
        continue;
      }
      state.patrols++;
      let capLogged = false;
      for (const finding of queue) {
        if (stopping) break;
        const fp = finding.fingerprint;
        const prior = (await listFindings()).find((item) => item.fingerprint === fp);
        const hasFailedResult = ['failed', 'retry-later'].includes(prior?.steps?.fix?.result?.status);
        const repairGate = needsGateRepair(prior);
        if (await isStepDone(fp, 'gate') && !hasFailedResult && (!repairGate || prior.steps.gate.result?.status === 'gave-up')) {
          if (prior?.status === 'covered') await log({ event: 'skip', fingerprint: fp, data: { message: `skip fp=${fp} (covered)` } });
          else await log({ event: 'skip', fingerprint: fp, data: { message: `skip fp=${fp} (done)` } });
          continue;
        }
        const fixStep = prior?.steps?.fix;
        const fixDone = fixStep?.done === true;
        const fixStatus = fixStep?.result?.status;
        if (fixDone && ['no-change', 'gave-up'].includes(fixStatus)) {
          await log({ event: 'skip', fingerprint: fp, data: { message: `skip fp=${fp} (${fixStatus})` } });
          continue;
        }
        let checkpoint = await inspectCheckpoint(fp, { checkpointRoot: join(stateRoot, 'checkpoints') });
        const failedFix = checkpoint?.phase === 'failed' || hasFailedResult;
        const fixAttempts = prior?.fixAttempts ?? 0;
        if (failedFix && fixAttempts >= 2) {
          await log({ event: 'skip', fingerprint: fp, data: { message: `skip fp=${fp} (gave-up)` } });
          continue;
        }
        const retry = failedFix || (repairGate && (!checkpoint || checkpoint.phase === 'finished'));
        const finished = checkpoint?.phase === 'finished';
        const runsFix = retry || (!fixDone && (!checkpoint || finished || ['input', 'fix'].includes(checkpoint.nextNode)));
        if (state.tirionRuns >= maxRuns && runsFix) {
          if (!capLogged) { await log({ event: 'cap-reached', data: { tirionRuns: state.tirionRuns, maxRuns } }); capLogged = true; }
          continue;
        }
        if (retry && checkpoint) {
          const checkpointPath = join(stateRoot, 'checkpoints', `${fp}.json`);
          const archiveDir = join(stateRoot, 'checkpoints', 'failed');
          await mkdir(archiveDir, { recursive: true });
          await rename(checkpointPath, join(archiveDir, `${fp}-${Date.now()}.json`));
          checkpoint = null;
        }
        const resume = checkpoint && !finished;
        const attempts = Math.max(fixAttempts, repairGate ? prior.gateAttempts ?? 0 : 0);
        await log({ event: resume ? 'resume' : 'run', fingerprint: fp, data: resume
          ? { message: `resume fp=${fp} at step=${checkpoint.nextNode}`, phase: checkpoint.phase }
          : retry ? { retry: attempts + 1 } : {} });
        active = true;
        let result;
        try { result = await runOrResume(finding, { repoDir: dir, baseBranch: config.TARGET_BRANCH, log, retry }); }
        catch (error) { await log({ event: 'finding-error', level: 'error', fingerprint: fp, data: { message: error.message } }); }
        finally { active = false; }
        if (runsFix && result?.tirionStarted !== false) state.tirionRuns++;
        await save();
      }
      await save();
      if (once || stopping || clock() >= new Date(state.endsAt)) break;
      const now = clock(); const next = Math.min(new Date(state.endsAt).getTime(), now.getTime() + config.PATROL_INTERVAL_MINUTES * 60000);
      await sleep(Math.max(0, next - now.getTime()));
    } while (true);
    if (!state.reportWritten) {
      await clerk({ shiftId, startedAt: new Date(state.startedAt), endedAt: clock(), publish: !noPublish, log });
      state.reportWritten = true; await save();
    }
    await log({ event: 'shift-stop', data: { shiftId, tirionRuns: state.tirionRuns } });
    return state;
  } finally {
    clearInterval(heartbeat); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}

function parseArgs(args) {
  const result = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--once') result.once = true;
    else if (arg === '--no-publish') result.noPublish = true;
    else if (['--hours', '--target', '--max-runs', '--shift-id'].includes(arg)) {
      const value = args[++i]; if (!value) throw new Error(`Missing value for ${arg}`);
      result[{ '--hours': 'hours', '--target': 'target', '--max-runs': 'maxRuns', '--shift-id': 'shiftId' }[arg]] = arg.includes('hours') || arg.includes('runs') ? Number(value) : value;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return result;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runShift(parseArgs(process.argv.slice(2))).catch((error) => { console.error(error); process.exitCode = 1; });
}
export default runShift;
