import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { functionModel } from '@future-agi/omega-core/testing';
import { writeMorningReport as report } from '../src/agents/clerk.js';

const writeMorningReport = (options) => report({ voice: false, log: async () => {}, ...options });

const start = '2026-12-20T00:00:00.000Z';
const end = '2026-12-20T12:00:00.000Z';
function fixture() {
  return [
    { fingerprint: 'fixed', tool: 'sonar', title: 'Injection <script>', file: 'src/a.js', line: 4, steps: { triage: { result: { decision: 'auto-fix' } }, gate: { result: { status: 'opened', url: 'https://github.com/x/y/pull/12' }, completedAt: '2026-12-20T05:00:00Z' } } },
    { fingerprint: 'secret', tool: 'gitleaks', ruleId: 'AWS Key', title: 'Leaked key', file: 'config.js', line: 9, secret: 'DO_NOT_LEAK_123', steps: { triage: { result: { decision: 'needs-human' } }, fix: { result: { status: 'fixed' }, completedAt: '2026-12-20T05:01:00Z' } } },
    { fingerprint: 'mal', tool: 'osv', ruleId: 'MAL-2023-1', severity: 'MALICIOUS', package: 'bad', title: 'Malicious package', steps: { triage: { result: { decision: 'needs-human' } }, triageDone: { completedAt: '2026-12-20T05:02:00Z' } } },
    { fingerprint: 'major', tool: 'osv', package: 'pkg', title: 'Major bump', steps: { triage: { result: { decision: 'needs-human', reason: 'major-version dependency bump' } }, fix: { completedAt: '2026-12-20T05:03:00Z' } } },
    { fingerprint: 'fail', title: 'Broken tests', file: 'src/b.js', lastFixError: 'Tests broke\nmore', steps: { fix: { result: { status: 'gave-up' }, completedAt: '2026-12-20T05:04:00Z' } } },
    { fingerprint: 'skip', title: 'Low risk', steps: { triage: { result: { decision: 'skip' } }, triageDone: { completedAt: '2026-12-20T05:05:00Z' } } },
  ];
}
async function temp(run) {
  const dir = await mkdtemp(join(tmpdir(), 'lantern-clerk-'));
  const keys = ['DISCORD_WEBHOOK_URL', 'OMEGA_LIVE_MODEL', 'LANTERN_STATE_DIR', 'VOICE_NOTE'];
  const previous = keys.map((key) => [key, process.env[key]]);
  for (const key of keys) delete process.env[key];
  process.env.LANTERN_STATE_DIR = join(dir, 'state');
  try { await run(dir); }
  finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

test('writes both report formats, escapes HTML and redacts secret values', async () => temp(async (reportsDir) => {
  const result = await writeMorningReport({ shiftId: 's1', startedAt: start, endedAt: end, now: new Date('2026-12-20T12:00:00Z'), reportsDir, entries: fixture(), events: [] , publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  const html = await readFile(result.htmlPath, 'utf8');
  assert.match(md, /## ❌ Failed/); assert.match(md, /BURNED, rotate it/); assert.doesNotMatch(md, /DO_NOT_LEAK_123/);
  assert.doesNotMatch(md, /queued for the next shift/);
  assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script>/); assert.doesNotMatch(html, /DO_NOT_LEAK_123/);
  assert.match(html, /href="https:\/\/github\.com\/x\/y\/pull\/12"/);
  assert.match(md, /## 🩹 What went wrong/);
}));

test('failed section is present without failures; repeated publish edits the same issue and skips Discord when unset', async () => temp(async (reportsDir) => {
  const calls = [];
  const stateDir = join(reportsDir, 'state');
  const exec = async (_cmd, args) => { calls.push(args); return args[1] === 'list' ? { code: 0, stdout: '[]' } : args[1] === 'create' ? { code: 0, stdout: 'https://github.com/a/b/issues/7' } : { code: 0, stdout: '' }; };
  await writeMorningReport({ shiftId: 's2', startedAt: start, endedAt: end, reportsDir, stateDir, now: new Date('2026-12-20T12:00:00Z'), entries: [], events: [], exec });
  await writeMorningReport({ shiftId: 's2', startedAt: start, endedAt: end, reportsDir, stateDir, now: new Date('2026-12-20T12:00:00Z'), entries: [], events: [], exec });
  assert.equal(calls.filter((args) => args[1] === 'create').length, 1);
  assert.equal(calls.filter((args) => args[1] === 'edit').length, 1);
  const md = await readFile(join(reportsDir, 's2.md'), 'utf8'); assert.match(md, /No failures tonight/);
}));

test('matching issues prefer open then lowest number and persist the selected issue after edit', async () => temp(async (reportsDir) => {
  const stateDir = join(reportsDir, 'state');
  let listCalls = 0;
  const calls = [];
  const exec = async (_cmd, args) => {
    calls.push(args);
    if (args[1] === 'list') {
      listCalls++;
      return { code: 0, stdout: JSON.stringify([
        { number: 3, title: 'Lantern shift report choose-me', state: 'CLOSED' },
        { number: 9, title: 'Lantern shift report choose-me', state: 'OPEN' },
        { number: 4, title: 'Lantern shift report choose-me', state: 'OPEN' },
      ]) };
    }
    return { code: 0, stdout: '' };
  };
  const options = { shiftId: 'choose-me', startedAt: start, endedAt: end, reportsDir, stateDir, entries: [], events: [], exec };
  await writeMorningReport(options);
  assert.equal(calls.find((args) => args[1] === 'edit')[2], '4');
  assert.deepEqual(JSON.parse(await readFile(join(stateDir, 'choose-me.json'), 'utf8')), { issueNumber: 4 });
  await writeMorningReport(options);
  assert.equal(listCalls, 1);
  assert.equal(calls.filter((args) => args[1] === 'edit').length, 2);
}));

test('major upgrades are grouped and ledger steps supply patrol lines when events are absent', async () => temp(async (reportsDir) => {
  const entries = [
    { fingerprint: 'a1', package: 'brace-expansion', title: 'brace', steps: { triage: { result: { decision: 'needs-human', reason: 'major-version upgrade' } }, fix: { result: { status: 'failed' }, completedAt: '2026-12-20T05:00:00Z' } } },
    { fingerprint: 'a2', package: 'brace-expansion', title: 'brace', steps: { triage: { result: { decision: 'needs-human', reason: 'major-version upgrade' } }, gate: { result: { status: 'blocked' }, completedAt: '2026-12-20T06:00:00Z' } } },
    { fingerprint: 'b1', package: 'other', title: 'other', steps: { triage: { result: { decision: 'needs-human', reason: 'major-version upgrade' }, completedAt: '2026-12-20T07:00:00Z' } } },
  ];
  const result = await writeMorningReport({ shiftId: 'ledger', startedAt: start, endedAt: end, reportsDir, entries, events: [], publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  assert.match(md, /brace-expansion — 2 vulnerabilities/);
  assert.match(md, /other — 1 vulnerability/);
  assert.equal((md.match(/brace-expansion —/g) ?? []).length, 1);
  assert.match(md, /10:30  brace in the codebase/);
  assert.match(md, /11:30  brace in the codebase/);
}));

test('most urgent handover wording matches singular and plural finding counts', async () => temp(async (reportsDir) => {
  const makeEntry = (fingerprint, tool, ruleId, extra = {}) => ({ fingerprint, tool, ruleId, ...extra, steps: { triage: { result: { decision: 'needs-human' } }, triageDone: { completedAt: '2026-12-20T05:00:00Z' } } });
  const singular = await writeMorningReport({ shiftId: 'urgent-one', startedAt: start, endedAt: end, reportsDir, entries: [makeEntry('s1', 'gitleaks', 'AWS Key'), makeEntry('m1', 'osv', 'MAL-1', { severity: 'MALICIOUS' })], events: [], publish: false });
  const singularMd = await readFile(singular.markdownPath, 'utf8');
  assert.match(singularMd, /1 leaked secret \(rotate it\), 1 malicious package \(remove it\)/);
  assert.match(singularMd, /the key is BURNED, rotate it/);
  const entries = [
    ...Array.from({ length: 5 }, (_, i) => makeEntry(`s${i}`, 'gitleaks', `Secret ${i}`)),
    ...Array.from({ length: 2 }, (_, i) => makeEntry(`m${i}`, 'osv', `MAL-${i}`, { severity: 'MALICIOUS' })),
    { fingerprint: 'secret-two', tool: 'gitleaks', ruleId: 'GitHub Token', steps: { triage: { result: { decision: 'needs-human' } } } },
    { fingerprint: 'secret-three', tool: 'gitleaks', ruleId: 'Private Key', steps: { triage: { result: { decision: 'needs-human' } } } },
    { fingerprint: 'secret-four', tool: 'gitleaks', ruleId: 'Password', steps: { triage: { result: { decision: 'needs-human' } } } },
    { fingerprint: 'secret-five', tool: 'gitleaks', ruleId: 'Generic Secret', steps: { triage: { result: { decision: 'needs-human' } } } },
    { fingerprint: 'mal-one', tool: 'osv', ruleId: 'MAL-1', severity: 'MALICIOUS', package: 'bad-one', steps: { triage: { result: { decision: 'needs-human' } } } },
    { fingerprint: 'mal-two', tool: 'osv', ruleId: 'MAL-2', severity: 'MALICIOUS', package: 'bad-two', steps: { triage: { result: { decision: 'needs-human' } } } },
  ];
  const plural = await writeMorningReport({ shiftId: 'urgent-many', startedAt: start, endedAt: end, reportsDir, entries, events: [], publish: false });
  const pluralMd = await readFile(plural.markdownPath, 'utf8');
  assert.match(pluralMd, /9 leaked secrets \(rotate them\), 4 malicious packages \(remove them\)/);
}));

test('more than five needs-human entries link to the full report for this shift', async () => temp(async (reportsDir) => {
  const entries = Array.from({ length: 7 }, (_, index) => ({ fingerprint: `need-${index}`, title: `Finding ${index}`, file: `src/${index}.js`, steps: { triage: { result: { decision: 'needs-human' }, completedAt: '2026-12-20T05:00:00Z' } } }));
  const result = await writeMorningReport({ shiftId: 'many-needs', startedAt: start, endedAt: end, now: new Date('2026-12-20T12:00:00Z'), reportsDir, entries, events: [], publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  assert.match(md, /\+2 more \(full list in reports\/many-needs\.html\)/);
}));

test('older needs-human findings are summarized honestly and collapsed in HTML', async () => temp(async (reportsDir) => {
  const older = Array.from({ length: 7 }, (_, index) => ({ fingerprint: `old-${index}`, title: `Older ${index}`, file: `src/old-${index}.js`, steps: { triage: { result: { decision: 'needs-human' } } } }));
  const result = await writeMorningReport({ shiftId: 'older-needs', startedAt: start, endedAt: end, now: new Date('2026-12-20T12:00:00Z'), reportsDir, entries: older, events: [{ event: 'patrol', timestamp: start }], publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  const html = await readFile(result.htmlPath, 'utf8');
  assert.match(md, /Nothing new needs you tonight; 7 older items from earlier shifts still do\./);
  assert.match(md, /### Other/);
  assert.match(md, /\+2 more \(full list in reports\/older-needs\.html\)/);
  assert.match(md, /0 for you \(7 older\)/);
  assert.match(html, /<details><summary>7 older items from earlier shifts<\/summary>/);
  assert.match(html, /Older 0/);
}));

test('shift events drive failed fixes, current PRs and patrol counts', async () => temp(async (reportsDir) => {
  const entries = [
    { fingerprint: 'ajv', package: 'ajv', title: 'Prototype Pollution in Ajv', steps: { triage: { result: { decision: 'auto-fix' } } } },
    { fingerprint: 'body', package: 'body-parser', title: 'body-parser denial of service', steps: { triage: { result: { decision: 'auto-fix' } } } },
    { fingerprint: 'brace', package: 'brace-expansion', title: 'brace-expansion DoS', steps: { triage: { result: { decision: 'auto-fix' } } } },
    { fingerprint: 'fallback', title: 'Fallback timeout', steps: { triage: { result: { decision: 'auto-fix' } } } },
    { fingerprint: 'current', title: 'Current fix', steps: { gate: { result: { status: 'opened', number: 3, url: 'https://example.test/pull/3' } } } },
    { fingerprint: 'old', title: 'Earlier fix', steps: { gate: { result: { status: 'opened', number: 2, url: 'https://example.test/pull/2' } } } },
  ];
  const events = [
    { event: 'patrol', timestamp: start, data: { findings: 398, queue: 69 } },
    { event: 'gate', fingerprint: 'current', timestamp: end, data: { status: 'opened', number: 3, url: 'https://example.test/pull/3' } },
    { event: 'fix', fingerprint: 'ajv', timestamp: end, data: { status: 'failed', exitCode: 1, stderr: 'tirion: session sess_d368405382d5f891\ntool: shell, npm view ajv@6.12.6 dist.integrity\npermission: shell, npm view ajv@6.12.6 dist.integrity, denied under fail-on-ask: Auto was not sure enough' } },
    { event: 'fix', fingerprint: 'body', timestamp: end, data: { status: 'failed', exitCode: 143, stderr: 'tirion: session sess_31549a7999de5d02\ntool: grep, body-parser\ntirion: cancelled after 2m 00s, 8 tool calls\nerror: interrupted by termination signal (SIGTERM)' } },
    { event: 'fix', fingerprint: 'brace', timestamp: end, data: { status: 'failed', exitCode: 1, stderr: 'tirion: session sess_dea0a6d80f472c28\nerror: non-interactive prompt requested permission; rerun with --prompt-permission-mode auto-approve-ask' } },
    { event: 'fix', fingerprint: 'fallback', timestamp: end, data: { status: 'failed', exitCode: 143, stderr: 'tool: grep, something' } },
  ];
  const result = await writeMorningReport({ shiftId: 'event-report', startedAt: start, endedAt: end, reportsDir, entries, events, publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  assert.match(md, /398 findings on patrol \(69 auto-fixable\)/);
  assert.match(md, /Patrolled .*398 findings on patrol \(69 auto-fixable\)/);
  assert.match(md, /1 fix ready for review/);
  assert.match(md, /Still waiting for review from earlier shifts: #2/);
  assert.match(md, /Prototype Pollution in Ajv — Tirion's headless permission mode blocked `npm view ajv@6\.12\.6 dist\.integrity` — will be retried next shift/);
  assert.match(md, /body-parser denial of service — Tirion was stopped after 2m 00s \(time limit\) — will be retried next shift/);
  assert.match(md, /brace-expansion DoS — non-interactive prompt requested permission; rerun with --prompt-permission-mode auto-approve-ask — will be retried next shift/);
  assert.match(md, /4 unresolved fixes: ajv, body-parser, brace-expansion, Fallback timeout/);
  assert.match(md, /Fallback timeout — Tirion was stopped \(time limit\) — will be retried next shift/);
  assert.match(md.split('\n')[0], /398 findings on patrol \(69 auto-fixable\)/);
  assert.ok(md.split('\n').slice(0, 5).some((line) => line.includes('4 unresolved')));
  assert.doesNotMatch(md, /9 fixes ready/);
}));

test('the last queue measurement drives cap and stats lines, even without ledger events for the items', () => temp(async (reportsDir) => {
  const items = ['set-value', 'shelljs', 'tmp', 'xml2js', 'src/app.js', 'hidden-one', 'hidden-two'].map((name, index) => ({
    fingerprint: name, ...(index === 4 ? { file: name } : { package: name }), ruleId: 'R1',
  }));
  const cap = { event: 'cap-reached', timestamp: '2026-12-20T05:01:00Z', data: { maxRuns: 24 } };
  const waiting = (items, timestamp) => ({ event: 'queue-waiting', timestamp, data: { count: items.length, items } });
  const entries = items.map((item) => ({ ...item, steps: { triage: { result: { decision: 'auto-fix' } } } }));
  const options = { shiftId: 'waiting', startedAt: start, endedAt: end, reportsDir, entries, publish: false };
  const measured = await writeMorningReport({ ...options, events: [waiting(items.slice(0, 1), start), cap, waiting(items, end)] });
  const line = 'Hit the cap of 24 Tirion runs at 10:31; 7 auto-fix findings wait for the next shift: set-value, shelljs, tmp, xml2js, src/app.js, +2 more.';
  const md = await readFile(measured.markdownPath, 'utf8');
  assert.ok(md.includes(`- ${line}`));
  assert.match(md, /7 queued for the next shift/);
  assert.doesNotMatch(md, /hidden-one|hidden-two/);
  assert.ok((await readFile(measured.htmlPath, 'utf8')).includes(`<li>${line}</li>`));

  const zero = await writeMorningReport({ ...options, events: [cap, waiting(items, start), waiting([], end)] });
  const zeroMd = await readFile(zero.markdownPath, 'utf8');
  assert.match(zeroMd, /Hit the cap of 24 Tirion runs at 10:31; 0 auto-fix findings wait for the next shift\./);
  assert.match(zeroMd, /0 queued for the next shift/);

  const legacy = await writeMorningReport({ ...options, events: [cap] });
  const legacyMd = await readFile(legacy.markdownPath, 'utf8');
  assert.match(legacyMd, /Hit the cap of 24 Tirion runs at 10:31\./);
  assert.doesNotMatch(legacyMd, /for the next shift/);
}));

test('waiting work without a shift cap still appears in What went wrong', () => temp(async (reportsDir) => {
  const events = [
    { event: 'patrol-cap', timestamp: start },
    { event: 'queue-waiting', timestamp: end, data: { count: 1, items: [{ fingerprint: 'fp', package: 'tmp', ruleId: 'R1' }] } },
  ];
  const result = await writeMorningReport({ shiftId: 'waiting-uncapped', startedAt: start, endedAt: end, reportsDir, entries: [], events, publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  assert.match(md, /What went wrong\n- 1 auto-fix finding waits for the next shift: tmp\./);
  assert.doesNotMatch(md, /Hit the cap/);
  assert.match(md, /1 queued for the next shift/);
}));

test('covered findings appear under their PR and in stats', async () => temp(async (reportsDir) => {
  const entries = [
    { fingerprint: 'pr', title: 'Primary', file: 'src/a.js', line: 4, steps: { gate: { result: { status: 'opened', url: 'https://github.com/x/y/pull/12' }, completedAt: '2026-12-20T05:00:00Z' } } },
    { fingerprint: 'covered', status: 'covered', title: 'Sibling', file: 'src/a.js', line: 5, steps: { gate: { result: { status: 'covered', coveredBy: 'pr', url: 'https://github.com/x/y/pull/12' }, completedAt: '2026-12-20T05:01:00Z' } } },
  ];
  const result = await writeMorningReport({ shiftId: 'covered', startedAt: start, endedAt: end, reportsDir, entries, events: [{ event: 'gate', fingerprint: 'pr', timestamp: '2026-12-20T05:00:00Z', data: { status: 'opened', number: 12, url: 'https://github.com/x/y/pull/12' } }], publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  assert.match(md, /also covers 1 finding: Sibling \(src\/a\.js:5\)/);
  assert.match(md, /1 covered/);
}));

test('Discord uses multipart for an audio note and JSON without one', async () => temp(async (reportsDir) => {
  const previous = process.env.DISCORD_WEBHOOK_URL;
  process.env.DISCORD_WEBHOOK_URL = 'https://discord.invalid/webhook';
  try {
    const requests = [];
    const fetch = async (_url, options) => { requests.push(options); return { ok: true }; };
    const exec = async (cmd, args) => { if (cmd === 'edge-tts') await writeFile(args.at(-1), 'mp3 bytes'); return args[1] === 'list' ? { code: 0, stdout: '[]', stderr: '' } : { code: 0, stdout: '', stderr: '' }; };
    await writeMorningReport({ shiftId: 'audio', voice: true, startedAt: start, endedAt: end, reportsDir, stateDir: join(reportsDir, 'state'), now: new Date('2026-12-20T12:00:00Z'), entries: [], events: [], exec, fetch });
    assert.ok(requests[0].body instanceof FormData);
    assert.ok(requests[0].body.get('payload_json'));
    assert.equal(requests[0].body.get('files[0]').name, 'lantern-audio.mp3');
    assert.ok(JSON.parse(requests[0].body.get('payload_json')).content.length <= 2000);
    await writeMorningReport({ shiftId: 'no-audio', startedAt: start, endedAt: end, reportsDir, entries: [], events: [], voice: false, publish: false, fetch });
    // Publishing is disabled above, so use a published run with a no-op issue CLI.
    await writeMorningReport({ shiftId: 'no-audio-published', startedAt: start, endedAt: end, reportsDir, stateDir: join(reportsDir, 'state'), entries: [], events: [], voice: false, fetch, exec: async (_cmd, args) => args[1] === 'list' ? { code: 0, stdout: '[]' } : { code: 0, stdout: 'https://github.com/a/b/issues/2' } });
    assert.equal(typeof requests[1].body, 'string');
    assert.ok(JSON.parse(requests[1].body).content.length <= 2000);
  } finally { if (previous === undefined) delete process.env.DISCORD_WEBHOOK_URL; else process.env.DISCORD_WEBHOOK_URL = previous; }
}));

test('restart and voice failures are reported without preventing report output', async () => temp(async (reportsDir) => {
  const logged = [];
  const result = await writeMorningReport({ shiftId: 'restart', voice: true, startedAt: start, endedAt: end, reportsDir, entries: [{ fingerprint: 'fp', title: 'A finding' }], publish: false, events: [
    { event: 'shift-start', timestamp: start }, { event: 'patrol', timestamp: '2026-12-20T04:00:00Z' }, { event: 'run', timestamp: '2026-12-20T04:01:00Z', fingerprint: 'fp' },
    { event: 'shift-resume', timestamp: '2026-12-20T04:02:00Z' }, { event: 'patrol', timestamp: '2026-12-20T04:03:00Z' },
    { event: 'skip', timestamp: '2026-12-20T04:04:00Z' }, { event: 'resume', timestamp: end, fingerprint: 'fp', data: { message: 'resume fp=fp at step=fix' } },
  ], log: async (event) => logged.push(event), exec: async () => ({ code: 1, stderr: 'missing edge-tts' }) });
  const md = await readFile(result.markdownPath, 'utf8');
  assert.match(md, /Lantern was stopped at .* and restarted at .*; it picked up A finding at step fix without redoing finished work\./);
  assert.equal(result.voicePath, null);
  assert.equal(logged[0].event, 'voice-note-skipped');
}));

test('same-day shift IDs keep reports and audio separate', () => temp(async (reportsDir) => {
  const options = { startedAt: start, endedAt: end, now: new Date(end), reportsDir, publish: false, voice: true, entries: [], events: [],
    exec: async (_cmd, args) => { await writeFile(args.at(-1), 'audio'); return { code: 0 }; } };
  const first = await writeMorningReport({ ...options, shiftId: 'first-night' });
  const text = await readFile(first.markdownPath, 'utf8');
  const next = await writeMorningReport({ ...options, shiftId: 'second-night', events: [{ event: 'patrol', timestamp: end, data: { findings: 42 } }] });
  for (const [key, extension] of Object.entries({ markdownPath: 'md', htmlPath: 'html', voicePath: 'mp3' })) {
    assert.equal(first[key], join(reportsDir, `first-night.${extension}`));
    assert.equal(next[key], join(reportsDir, `second-night.${extension}`));
  }
  assert.equal(await readFile(first.markdownPath, 'utf8'), text);
  assert.match(await readFile(next.htmlPath, 'utf8'), /src="second-night\.mp3"/);
}));

test('report counts attempts, gives plain reasons for dependency blocks, and records terminal outcomes', () => temp(async (reportsDir) => {
  const fp = 'pkg';
  const evt = (event, fingerprint, data) => ({ event, fingerprint, data, timestamp: end });
  const verification = (status, checks) => ({ status, checks, package: 'example', ruleId: 'GHSA-1' });
  const events = [evt('run', fp, {}), evt('fix', fp, { status: 'fixed' }),
    evt('verify-deps', fp, verification('failed', { integrity: { status: 'failed', reason: 'missing integrity hashes' } })),
    evt('gate', fp, { status: 'gate-failed', reason: 'invalid lockfile' }),
    evt('run', fp, {}), evt('fix', fp, { status: 'fixed' }),
    evt('verify-deps', fp, verification('failed', { 'npm ci': { status: 'failed', reason: 'lockfile mismatch' } })),
    evt('gate', fp, { status: 'gave-up', reason: 'lockfile mismatch' }),
    evt('fix', 'prime', { status: 'gave-up', tirionStarted: false, stderr: 'npm cache priming failed: not available' }),
    evt('resume', 'verified', { step: 'gate' }),
    evt('verify-deps', 'verified', verification('passed', {})), evt('verify-deps', 'verified', verification('passed', {})),
    evt('gate', 'verified', { status: 'retry-later', reason: 'SonarQube quality gate timed out' }),
  ];
  const entries = [{ fingerprint: fp, title: 'A dependency', tool: 'osv' }, { fingerprint: 'prime', title: 'A priming failure' }, { fingerprint: 'verified', title: 'A timeout' }];
  const report = await writeMorningReport({ shiftId: 'dependency-results', startedAt: start, endedAt: end, reportsDir, entries, events, publish: false });
  const md = await readFile(report.markdownPath, 'utf8');
  assert.match(md, /3 fix attempts · 3 failed · 2 gave up/);
  const wrong = md.split('## 🩹 What went wrong')[1].split('## ✅ Fixed')[0];
  assert.match(wrong, /Dependency gate: 1 verified, 2 blocked/);
  assert.match(wrong, /blocked example \(GHSA-1\): The lockfile did not pass integrity checks: missing integrity hashes/);
  assert.match(wrong, /blocked example \(GHSA-1\): The dependencies could not be installed from the lockfile: lockfile mismatch/);
  assert.match(md, /A dependency — Gave up: lockfile mismatch/);
  assert.match(md, /A priming failure — Gave up: npm cache priming failed/);
  assert.match(md, /A timeout — SonarQube quality gate timed out/);
  assert.ok(md.split('\n').slice(0, 5).every((line) => line.length < 115));
}));

test('the report lists introduced advisories once per verified fix in What went wrong', () => temp(async (reportsDir) => {
  const qs = [1, 2, 3].map((id) => ({ package: 'qs', version: '6.13.0', ruleId: `GHSA-qs-${id}` }));
  const verification = (pkg, introducedAdvisories, status = 'passed') => ({
    event: 'verify-deps', fingerprint: pkg, timestamp: end,
    data: { status, package: pkg, ruleId: `GHSA-${pkg}`, checks: { osv: { introducedAdvisories } } },
  });
  const express = verification('express', qs);
  const events = [express, express, verification('marked', [{ package: 'marked', version: '1.0.0', ruleId: 'GHSA-new' }]),
    verification('safe', []), verification('blocked', qs, 'failed'), verification('retried', qs), verification('retried', [])];
  const result = await writeMorningReport({ shiftId: 'introduced', startedAt: start, endedAt: end, reportsDir, entries: [], events, publish: false });
  const md = await readFile(result.markdownPath, 'utf8');
  const wrong = md.split('## 🩹 What went wrong')[1].split('## ✅ Fixed')[0];
  assert.deepEqual(wrong.split('\n').filter((line) => line.includes('brings in')), [
    '- The express upgrade clears GHSA-express but brings in 3 new advisories (qs).',
    '- The marked upgrade clears GHSA-marked but brings in 1 new advisory (marked).',
  ]);
}));

test('invalid model output falls back to the template', async () => temp(async (reportsDir) => {
  const logged = [];
  const result = await writeMorningReport({ shiftId: 's3', startedAt: start, endedAt: end, reportsDir, entries: fixture(), events: [{ timestamp: start, event: 'gate', fingerprint: 'fixed', data: { status: 'opened', url: 'https://example.test/pr/2' } }], model: functionModel({ id: 'bad-clerk', respond: () => '["changed https://bad.test"]' }), log: async (event) => logged.push(event), publish: false });
  assert.equal(logged.filter((event) => event.event === 'clerk-fallback').length, 1);
  const md = await readFile(result.markdownPath, 'utf8'); assert.match(md, /https:\/\/example\.test\/pr\/2/);
}));
