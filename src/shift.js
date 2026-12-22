import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from './config.js';
import { createRunLog } from './log.js';
import { scout as defaultScout } from './agents/scout.js';
import { triage as defaultTriage } from './agents/triage.js';
import { runOrResume as defaultRun } from './workflow.js';
import { runPatrol } from './patrol.js';
import { writeMorningReport } from './report/index.js';
import { stateDirectory } from './ledger.js';
import { withStateLock } from './state-lock.js';
import { drainQueue } from './shift-finding.js';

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
  const stateRoot = stateDirectory();
  return withStateLock(stateRoot, () => runLockedShift(stateRoot, options));
}

async function patrolTarget({ dir, target, patrols, exec, scout, triage, log }) {
  if (patrols > 0) {
    await exec('git', ['-C', dir, 'fetch', 'origin', '--prune']);
    await exec('git', ['-C', dir, 'checkout', config.TARGET_BRANCH]);
    await exec('git', ['-C', dir, 'merge', '--ff-only', `origin/${config.TARGET_BRANCH}`]);
    await exec('gh', ['repo', 'set-default', target], { cwd: dir });
  }
  const { findings = [], queue = [] } = await runPatrol({ directory: dir, projectKey: config.SONAR_TARGET_PROJECT_KEY, log, scout, triage });
  await log({ event: 'patrol', data: { findings: findings.length, queue: queue.length, workflow: 'lantern-patrol' } });
  return queue;
}

async function patrolUntilEnd({ once, clock, sleep, state, save, stopping, log, ...context }) {
  let patrolErrorStreak = 0;
  do {
    if (stopping()) break;
    let queue;
    try {
      queue = await patrolTarget({ ...context, patrols: state.patrols, log });
      patrolErrorStreak = 0;
    } catch (error) {
      const message = String(error?.message ?? error).split(/\r?\n/, 1)[0];
      const streak = ++patrolErrorStreak;
      await log({ event: 'patrol-error', level: 'error', data: streak >= 3 ? { message, streak } : { message } });
    }
    if (queue) {
      state.patrols++;
      await drainQueue(queue, { ...context, state, save, stopping, log, baseBranch: config.TARGET_BRANCH });
    }
    await save();
    const remaining = Date.parse(state.endsAt) - clock().getTime();
    if (once || stopping() || remaining <= 0) break;
    await sleep(Math.min(remaining, config.PATROL_INTERVAL_MINUTES * 60_000));
  } while (true);
}

async function runLockedShift(stateRoot, options) {
  const { hours = 7, target = config.TARGET_REPO, once = false, maxRuns = config.MAX_TIRION_RUNS_PER_SHIFT,
    maxPerPatrol = once ? Infinity : config.MAX_TIRION_RUNS_PER_PATROL,
    shiftId = istDate((options.clock ?? (() => new Date()))()), noPublish = false,
    scout = defaultScout, triage = defaultTriage, runOrResume = defaultRun, clerk = writeMorningReport,
    clock = () => new Date(), sleep = sleepDefault, log = createRunLog(shiftId), exec = defaultExec,
    heartbeatIntervalMs = config.HEARTBEAT_MINUTES * 60000 } = options;
  const unlimitedOnce = once && options.maxPerPatrol === undefined;
  if (!unlimitedOnce && (!Number.isSafeInteger(maxPerPatrol) || maxPerPatrol < 0)) {
    throw new Error('max-per-patrol must be a non-negative integer');
  }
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
    await patrolUntilEnd({ once, clock, sleep, state, save, stateRoot, maxRuns, maxPerPatrol, log, dir, target, exec, scout, triage,
      runOrResume, stopping: () => stopping, setActive: (value) => { active = value; } });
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

export function parseShiftArgs(args) {
  const values = { '--hours': 'hours', '--target': 'target', '--max-runs': 'maxRuns', '--max-per-patrol': 'maxPerPatrol', '--shift-id': 'shiftId' };
  const result = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--once') result.once = true;
    else if (arg === '--no-publish') result.noPublish = true;
    else if (Object.hasOwn(values, arg)) {
      const value = args[++i]; if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      result[values[arg]] = arg === '--target' || arg === '--shift-id' ? value : Number(value);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return result;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runShift(parseShiftArgs(process.argv.slice(2))).catch((error) => { console.error(error); process.exitCode = 1; });
}
export default runShift;
