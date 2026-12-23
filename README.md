# 🏮 Lantern

[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=yadnyeshkolte_lantern&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=yadnyeshkolte_lantern)
[![ci](https://github.com/yadnyeshkolte/lantern/actions/workflows/ci.yml/badge.svg)](https://github.com/yadnyeshkolte/lantern/actions/workflows/ci.yml)

**A night guard for your codebase.** Lantern is a small crew of AI agents that takes the
security night shift on your repo. It scans while you sleep, has
[Tirion](https://www.tirioncode.com) fix the safe problems, opens a pull request only when
SonarQube says the fix is clean, and leaves you an honest handover report in the morning.

Built with **Tirion**, running on **[Omega](https://github.com/future-agi/omega)**, checked by
**SonarQube Cloud**.

![The crew: Scout, Triage, Fixer, Gatekeeper, pull request, Night Clerk](docs/images/crew.png)

## Two real nights, in numbers

### Night 1: 20 December

On 20 December, Lantern ran a 7-hour shift against a fork of OWASP NodeGoat, with no one at the keyboard.
The full run log is in the repo: [`runs/2026-12-20-night.jsonl`](runs/2026-12-20-night.jsonl).

| | |
|---|---|
| Shift | 22:50 → 05:51 IST, 7h 0m |
| Patrols on Omega | 16 (each one rescans: 398 findings, 69 safe to auto-fix) |
| Heartbeats in the log | 83 |
| Tirion runs | 10, the cap for one shift |
| Pull requests | 7, each passed the SonarQube gate: [NodeGoat #5 – #11](https://github.com/yadnyeshkolte/NodeGoat/pulls?q=is%3Apr). **3 of them were wrong** (#9, #10, #11) and are closed: see [below](#when-a-green-gate-was-not-enough) |
| Pulled the plug | `kill -9` at 22:52 in the middle of a fix; the restart resumed it at the same step and it became PR #6 |
| Failed fixes | 3, named in the report with the reason; all 3 were retried the next day (#12 – #14; #13 and #14 were also wrong and are closed) |
| Merged | Nothing. Every change waits for a human. |

All 10 Tirion runs happened in the first 15 minutes. At 23:05 the shift hit its cap, and for the
rest of the night it kept patrolling and logging without starting new fixes. The morning report says so.

### Night 2: 22 December, after fixing what night 1 got wrong

Between the two nights Lantern got a real check for dependency fixes and a limit of 2 fixes per patrol
([why](#when-a-green-gate-was-not-enough)). Full log: [`runs/2026-12-22-night.jsonl`](runs/2026-12-22-night.jsonl).

| | |
|---|---|
| Shift | 21:44 → 04:44 IST, 7h 0m, no restarts |
| Patrols on Omega | 14 (the last one: 396 findings, 40 of them on the fix list, counting those already in a PR) |
| Tirion runs | 24, the cap for that shift, spread from 21:44 to 03:49 |
| Pull requests | 24, each through the dependency check and the SonarQube gate: [#12](https://github.com/yadnyeshkolte/NodeGoat/pull/12) repaired in place, and [#17 – #39](https://github.com/yadnyeshkolte/NodeGoat/pulls?q=is%3Apr+is%3Aopen) |
| Time per fix | about 31 s for Tirion, 81 s from picking a finding to a PR that is ready for review |
| Not reached | 4 packages: `set-value`, `shelljs`, `tmp`, `xml2js` |
| Merged | Nothing. Every change waits for a human. |

The next morning we checked those 24 PRs and #16 again from a fresh clone, without using Lantern's own code:

- **All 25 hold up.** Each installs with `npm ci`, has no missing integrity hash, and no longer has the
  advisory it set out to fix.
- **The app still runs.** On every branch NodeGoat starts and passes the same 19 checks as `master` (login, sessions,
  pages, markdown, static files), on Node 24 with the database stubbed. This was a check by hand; it is not part of
  Lantern's gate.
- **Two of Lantern's own statements were wrong.** The report said 0 fixes were waiting, but 4 were. And
  [#21](https://github.com/yadnyeshkolte/NodeGoat/pull/21) fixes `express` but brings in three `qs` advisories
  that `master` does not have, which the PR did not mention. Both now have a correcting comment. Tirion fixed the
  cause the same morning ([T15](docs/tirion/T15.txt)): the report now takes the number from what the queue measured, and a dependency PR
  names any advisory its upgrade brings in.

## What the crew does

| Agent | Job |
|---|---|
| **Scout** | Scans the target repo: SonarQube Cloud vulnerabilities and security hotspots, `osv-scanner` (vulnerable and **malicious** packages), `gitleaks` (committed secrets) |
| **Triage** | Removes duplicates and ranks findings, then decides: safe to auto-fix, needs a human, or skip |
| **Fixer** | Hands each safe finding to **Tirion** (`tirion --prompt`) on its own `lantern/*` branch |
| **Gatekeeper** | Runs checks and waits for the **SonarQube quality gate**. Green: marks the PR ready. Red: sends the issues back to Tirion (2 retries), then gives up and says why. **Never merges.** |
| **Night Clerk** | Writes the morning report: what was fixed, what needs you, and what went wrong |

## How the three tools work together

- **Omega runs the night.** Each patrol is the Omega workflow `lantern-patrol` (Scout → Triage →
  fix queue). Each finding then gets its own checkpointed Omega workflow (fix → gate → record), and
  the Fixer starts Tirion as an Omega subagent. Triage and the Night Clerk are Omega agents.
- **Tirion writes every code change.** Lantern never edits the target itself: each fix is a
  `tirion --prompt` run on the finding's own `lantern/*` branch.
- **SonarQube decides.** Scout reads SonarQube's open issues to pick work. Every PR stays a draft
  until the SonarQube quality gate on that PR passes. When the gate fails, its issues go back to
  Tirion for another try, up to 2 rounds. Lantern never merges anything.

Every fix ends up as a small pull request like this one: Tirion's three-line type check against a NoSQL
injection in NodeGoat.

![PR #6: a typeof check added to getUserByUserName](docs/images/pr-diff.png)

![Lantern's pull requests on the NodeGoat fork, each with a passing check](docs/images/fork-prs.png)

## Lantern was written by Tirion

Every file in [`src/`](src/) was written by Tirion (headless, through the Codex profile:
`gpt-6-luna` up to T11, `gpt-6.2-sol` from T12), one task at a time. Each task is a plain-text brief in [`docs/tirion/`](docs/tirion/),
and [`docs/TIRION_TASKS.md`](docs/TIRION_TASKS.md) lists them all, from T1 (the crash-safe ledger)
through T15 (counting what is still waiting). The human part was writing the briefs, reviewing the diffs and
committing. Tirion also fixed Lantern's own bugs as they showed up, including the dishonest first
morning report described below.

![Tirion finishing task T8, the shift loop: 43 tool calls, all 25 tests pass](docs/images/tirion-at-work.png)

Lantern's own code is analysed by SonarQube Cloud on every push to `main`, and the quality gate
is green ([dashboard](https://sonarcloud.io/summary/new_code?id=yadnyeshkolte_lantern)). CI runs
the 96 tests on every push to `main` and on every pull request.

## Pull the plug

Each finding's workflow is checkpointed after every step. Kill Lantern at 3 AM with `kill -9` and
start it again with the same `--shift-id`: finished findings are skipped, and the one that was cut
off resumes at the step where it stopped.

From the real night shift:

```
22:52:24  ⚡ kill -9 (the whole shift, Tirion included)
22:52:29  shift-resume 2026-12-20-night · Tirion runs so far: 1
22:52:40  skip fp=57f7e747 (done)
22:52:40  resume fp=56c17f78 at step=fix
22:53:04  fix fp=56c17f78 → fixed
22:53:49  gate fp=56c17f78 → opened https://github.com/yadnyeshkolte/NodeGoat/pull/6
```

Try it yourself, with no accounts, tokens or Docker:

```
npm install
npm run demo:plug:offline
```

It runs the real shift loop, ledger and checkpoints with a fake Tirion and fake scanners in a temp
folder, kills the process with `kill -9` in the middle of a fix, restarts it, and prints `PASS` only if
no finished fix ran twice. It takes a few seconds.

`npm run demo:plug` does the same with the real Tirion, SonarQube and GitHub:

![npm run demo:plug: kill -9 mid-fix, resume at step=fix, PR #14, PASS](docs/images/pull-the-plug.png)

## The morning report

The Night Clerk leaves a handover as a GitHub issue, a one-page HTML dashboard
(`reports/<shift-id>.html`) and a Discord message with a short voice note. The first five lines are
the whole story; the rest is detail. It always says what went wrong.

![Morning report dashboard for the 2026-12-20 night shift](docs/images/morning-report.png)

![The same report on Discord, with a 49-second voice note and a link to the GitHub issue](docs/images/discord.png)

The handover from the real night ([issue #4](https://github.com/yadnyeshkolte/lantern/issues/4)):

```
🏮 Good morning. 7h 0m on patrol, 398 findings on patrol (69 auto-fixable), 10 Tirion runs.
✅ 7 fixes ready for review; each passed the SonarQube gate.
❌ What went wrong: Lantern was stopped at 22:52 IST and restarted at 22:52; it picked up NoSQL
   Injection via unsanitized user input at step fix without redoing finished work. Hit the cap of
   10 Tirion runs at 23:05; 6 auto-fix findings wait for the next shift. 3 Tirion fixes failed:
   ajv, body-parser, brace-expansion.
👉 Nothing new needs you tonight; 220 older items from earlier shifts still do.
⚠️ Most urgent: 5 leaked secrets (rotate them), 1 malicious package (remove it).
```

### When the report was wrong

The first version of that report said "No failures tonight", because a failed fix goes back into
the queue. It also counted two older PRs as tonight's work. The issue was corrected the same morning
with a comment saying exactly what was wrong. Tirion then changed the Night Clerk to read failures
from the shift's run log, with the real reason for each.

![The correction comment on issue #4](docs/images/report-correction.png)

### When a green gate was not enough

Two days later we checked the dependency PRs by hand, and most did not hold up. Tirion had edited
`package-lock.json` as text: one lockfile was invalid JSON, two failed `npm ci`, three had lost their
integrity hashes, and three still had the vulnerability they claimed to fix. SonarQube passed them all,
because its gate does not check lockfiles, and Lantern only syntax-checked `.js` files.

Six PRs are closed, each with a comment saying what was wrong
([#9](https://github.com/yadnyeshkolte/NodeGoat/pull/9),
[#10](https://github.com/yadnyeshkolte/NodeGoat/pull/10),
[#11](https://github.com/yadnyeshkolte/NodeGoat/pull/11),
[#13](https://github.com/yadnyeshkolte/NodeGoat/pull/13),
[#14](https://github.com/yadnyeshkolte/NodeGoat/pull/14),
[#15](https://github.com/yadnyeshkolte/NodeGoat/pull/15)). Before a dependency PR opens, Lantern
now checks four things: the lockfile is valid, no integrity hash is missing, `npm ci` really installs it,
and a rescan no longer reports the advisory. Tirion no longer edits the lockfile by hand; it runs npm. We ran
the new gate on the seven old dependency PRs, and it blocks all seven, including #12, which we had left open.
The first fix through it was [#16](https://github.com/yadnyeshkolte/NodeGoat/pull/16), which replaces #9. On the
second night Lantern repaired #12 and replaced #11 and #13 with #18 and #17. The packages in #10, #14 and #15
have copies bundled inside other packages, so those now go to a human.

## Known limits

- **Default limits are 2 Tirion runs per patrol and 10 per shift.** Work beyond the patrol cap
  waits for the next patrol. Resuming a gate does not spend a Tirion run.
- **Fixes are syntax-checked (`node --check`) and gated by SonarQube**, but the target's own test
  suite is not run. A human reviews every PR.
- **The dependency PRs conflict with each other.** Each starts from `master` and edits the same two files, so of the
  300 possible pairs from the second night (with #16), 218 conflict. Merging one means refreshing most of the others.
- **An upgrade can bring in new advisories.** The PR lists them, but they do not block it; only new malicious
  packages do. A human decides.
- **SonarQube does not check lockfiles.** Lantern verifies dependency fixes separately, but
  an incompatible upgrade may still need runtime testing before merge.
- Secrets and malicious packages are never auto-fixed: rotating a key or removing a package is
  left to a human.

Design: [`docs/DESIGN.md`](docs/DESIGN.md). Operating it: [`docs/RUNBOOK.md`](docs/RUNBOOK.md).
Decisions and why: [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Run it

Requirements: Node ≥ 22.18, Docker (for the scanners), `gh` logged in, Tirion installed
with a model, a SonarQube Cloud token.

```sh
git clone https://github.com/yadnyeshkolte/lantern && cd lantern
npm install
cp .env.example .env      # fill in SONAR_TOKEN, TARGET_REPO, the model, etc.
npm test
npm run shift -- --hours 7
```

On Linux, keep the machine awake with
`systemd-inhibit --what=sleep:idle:handle-lid-switch npm run shift -- --hours 7`.
Logs go to `runs/`, morning reports to `reports/`. `npm run demo:plug` runs the pull-the-plug
test; see [`docs/RUNBOOK.md`](docs/RUNBOOK.md) for the rest.

## Example targets

- [`yadnyeshkolte/NodeGoat`](https://github.com/yadnyeshkolte/NodeGoat): a fork of OWASP NodeGoat, a deliberately vulnerable app
- [`yadnyeshkolte/json-pretty`](https://github.com/yadnyeshkolte/json-pretty): a real project

Lantern only scans repos you own, and only opens PRs on its own branches there.

## License

Apache-2.0

---

Built with help from Claude (Claude Code: reviews, docs and the demo video).
