import { fork } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const shiftId = 'offline-demo';
const fingerprints = ['finding-1', 'finding-2', 'finding-3'];
const worker = new URL('./demo-plug-offline-child.mjs', import.meta.url);
const say = (message, timestamp = new Date().toISOString()) => console.log(`${timestamp}  ${message}`);
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

function startChild(root, state, phase) {
  const child = fork(worker, [root, shiftId, phase, ...fingerprints], {
    cwd: root, env: { LANTERN_STATE_DIR: state, REPORT_AT: '06:00' }, execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (error) => resolve({ error }));
  });
  return { child, exited };
}

const exitReason = ({ code, signal, error }) => error?.message ?? signal ?? `exit code ${code}`;

async function waitFor(promise, description, signal) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      promise,
      delay(8_000, undefined, { signal: AbortSignal.any([signal, timer.signal]) }).then(() => {
        throw new Error(`Timed out waiting for ${description} (8 seconds)`);
      }),
    ]);
  } finally {
    timer.abort();
  }
}

async function snapshot(state) {
  const ledger = await readJson(join(state, 'ledger.json'));
  return Promise.all(fingerprints.map(async (fp) => {
    const checkpoint = await readJson(join(state, 'checkpoints', `${fp}.json`)).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const { status, steps } = ledger[fp] ?? {};
    return { fp, status, fix: steps?.fix?.done === true, gate: steps?.gate?.done === true, checkpoint };
  }));
}

async function checkEffects(root) {
  const effects = (await readFile(join(root, 'effects'), 'utf8')).trimEnd().split('\n');
  const count = (fp, step) => effects.filter((line) => line === `${fp} ${step}`).length;
  const problems = [];
  say('Appended side effects across both processes (including the interrupted fix call):');
  console.log('Finding     Fix calls  Gate calls');
  for (const [index, fp] of fingerprints.entries()) {
    const fixes = count(fp, 'fix');
    const gates = count(fp, 'gate');
    console.log(`${fp}   ${String(fixes).padStart(9)}  ${String(gates).padStart(10)}`);
    const expectedFixes = index === 1 ? 2 : 1;
    if (fixes !== expectedFixes) problems.push(`${fp} fix ran ${fixes} times (expected ${expectedFixes})`);
    if (gates !== 1) problems.push(`${fp} gate ran ${gates} times (expected 1)`);
  }
  if (problems.length) throw new Error(problems.join('; '));
}

async function showRestart(root) {
  const contents = await readFile(join(root, 'runs', `${shiftId}.jsonl`), 'utf8');
  const events = contents.trimEnd().split('\n').map((line) => JSON.parse(line));
  const start = events.findIndex(({ event }) => event === 'shift-resume');
  if (start === -1) throw new Error('No shift-resume event in the run log');
  const actions = events.slice(start + 1).filter(({ event }) => ['skip', 'resume', 'run'].includes(event));
  for (const entry of actions) say(entry.data.message ?? `run fp=${entry.fingerprint}`, entry.timestamp);
  const [skip, resume, run] = actions;
  return actions.length === 3 && skip.event === 'skip' && skip.fingerprint === fingerprints[0]
    && skip.data.message?.endsWith('(done)') && resume.event === 'resume' && resume.fingerprint === fingerprints[1]
    && resume.data.message?.endsWith('at step=fix') && run.event === 'run' && run.fingerprint === fingerprints[2];
}

async function runDemo(signal) {
  say('OFFLINE demo: scanners, Tirion, GitHub and the SonarQube gate are FAKED.');
  say('Real Lantern shift, Omega checkpoints, ledger, run log and SIGKILL. Triage is stubbed; reports are disabled.');
  const root = await mkdtemp(resolve(tmpdir(), 'lantern-plug-offline-'));
  const state = join(root, 'state');
  let active;
  try {
    signal.throwIfAborted();
    say(`Starting shift ${shiftId} with three findings`);
    const first = startChild(root, state, 'interrupt');
    active = first;
    await waitFor(Promise.race([
      new Promise((resolve) => first.child.once('message', resolve)).then((message) => {
        if (message !== 'inside-fix') throw new Error(`Unexpected child message: ${message}`);
      }),
      first.exited.then((result) => { throw new Error(`Child exited before the kill point: ${exitReason(result)}`); }),
    ]), 'the kill point (finding 2 inside fix)', signal);
    say(`Finding 2 is inside fix; sending SIGKILL to child ${first.child.pid}`);
    first.child.kill('SIGKILL');
    const killed = await first.exited;
    if (killed.signal !== 'SIGKILL') throw new Error(`Expected SIGKILL, got ${exitReason(killed)}`);

    say('On disk after SIGKILL (ledger and Omega checkpoints):');
    const before = await snapshot(state);
    for (const { fp, status, fix, gate, checkpoint } of before) {
      const saved = checkpoint ? `${checkpoint.phase}; completed=${checkpoint.completedNodeIds.join(',')}` : 'absent';
      say(`${fp}: ledger status=${status ?? 'unset'}, fix=${fix ? 'done' : 'not done'}, gate=${gate ? 'done' : 'not done'}; checkpoint=${saved}`);
    }
    const [done, interrupted, pending] = before;
    if (!done.fix || !done.gate || done.status !== 'pr-opened' || done.checkpoint?.phase !== 'finished'
        || interrupted.fix || interrupted.gate || !interrupted.checkpoint
        || ['finished', 'failed'].includes(interrupted.checkpoint.phase)
        || interrupted.checkpoint.completedNodeIds.join(',') !== 'input' || pending.checkpoint) {
      throw new Error('Disk state did not show one finished finding, one interrupted fix and one unstarted finding');
    }

    signal.throwIfAborted();
    say(`Restarting shift ${shiftId} in a new process`);
    active = startChild(root, state, process.argv.includes('--repeat-finished') ? 'repeat' : 'resume');
    const resumed = await waitFor(active.exited, 'the restarted shift to finish', signal);
    if (resumed.code !== 0) throw new Error(`Restarted child failed: ${exitReason(resumed)}`);
    const expectedRestart = await showRestart(root);
    await checkEffects(root);
    if (!expectedRestart) {
      throw new Error('Run log did not show finding 1 skipped, finding 2 resumed at fix, and finding 3 started normally');
    }
    if ((await snapshot(state)).some(({ status, gate, checkpoint }) => status !== 'pr-opened' || !gate || checkpoint?.phase !== 'finished')) {
      throw new Error('Not all findings finished on disk after restart');
    }
  } finally {
    if (active) {
      active.child.kill('SIGKILL');
      await active.exited;
    }
    await rm(root, { recursive: true, force: true });
  }
}

const stop = new AbortController();
const interrupt = (signal) => stop.abort(new Error(`Interrupted by ${signal}`));
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
try {
  await runDemo(stop.signal);
  stop.signal.throwIfAborted();
  say('PASS');
} catch (error) {
  say(`FAIL: ${(stop.signal.reason ?? error).message}`);
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
}
