# 🏮 Lantern

**A night guard for your codebase.** Lantern is a small crew of AI agents that takes the
security night shift on your repo. It scans while you sleep, has
[Tirion](https://www.tirioncode.com) fix the safe problems, opens a pull request only when
SonarQube says the fix is clean, and leaves you an honest handover report in the morning.

Built with **Tirion**, running on **[Omega](https://github.com/future-agi/omega)**, checked by
**SonarQube Cloud**.

## What the crew does

| Agent | Job |
|---|---|
| **Scout** | Scans the target repo: SonarQube Cloud vulnerabilities and security hotspots, `osv-scanner` (vulnerable and **malicious** packages), `gitleaks` (committed secrets) |
| **Triage** | Removes duplicates and ranks findings, then decides: safe to auto-fix, needs a human, or skip |
| **Fixer** | Hands each safe finding to **Tirion** (`tirion --prompt`) on its own `lantern/*` branch |
| **Gatekeeper** | Runs tests and waits for the **SonarQube quality gate**. Green: opens a PR. Red: sends the issues back to Tirion (2 retries), then gives up and says why. **Never merges.** |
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

## Pull the plug

Each finding's workflow is checkpointed after every step. Kill Lantern at 3 AM with `kill -9` and
start it again with the same `--shift-id`: finished findings are skipped, and the one that was cut
off resumes at the step where it stopped.

```
22:52:24  ⚡ kill -9 (the whole shift, Tirion included)
22:52:29  shift-resume 2026-12-20-night · Tirion runs so far: 1
22:52:40  skip fp=57f7e747 (done)
22:52:40  resume fp=56c17f78 at step=fix
22:53:04  fix fp=56c17f78 → fixed
22:53:49  gate fp=56c17f78 → opened https://github.com/yadnyeshkolte/NodeGoat/pull/6
```

Try it yourself with `npm run demo:plug`: it starts a short shift, kills it while Tirion is
mid-fix, restarts it and prints `PASS` when nothing finished was redone.

## The morning report

The Night Clerk leaves a handover as a GitHub issue, a one-page HTML dashboard
(`reports/<date>.html`) and a Discord message with a short voice note. It always says what went wrong.
This is the handover from a real 7-hour night shift against a NodeGoat fork:

```
🏮 Good morning. 7h 0m on patrol, 398 findings on patrol (69 auto-fixable), 10 Tirion runs.
✅ 7 fixes ready for review; each passed the SonarQube gate.
Still waiting for review from earlier shifts: #1, #2
❌ What went wrong: Lantern was stopped at 22:52 IST and restarted at 22:52; it picked up NoSQL
   Injection via unsanitized user input at step fix without redoing finished work. Hit the cap of
   10 Tirion runs at 23:05; 6 auto-fix findings wait for the next shift. 3 Tirion fixes failed:
   ajv, body-parser, brace-expansion.
```

The first version of that report said "No failures tonight", because a failed fix goes back into
the queue. It was corrected the same morning ([issue #4](https://github.com/yadnyeshkolte/lantern/issues/4)),
and failures are now read from the shift's run log.

<img src="docs/images/morning-report.png" alt="Lantern morning report dashboard" width="560">

Design: [`docs/DESIGN.md`](docs/DESIGN.md). Operating it: [`docs/RUNBOOK.md`](docs/RUNBOOK.md).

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

Built with help from Claude.
