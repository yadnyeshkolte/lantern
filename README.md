# 🏮 Lantern

**A night guard for your codebase.** Lantern is a small crew of AI agents that takes the
security night shift on your repo. It scans while you sleep, has
[Tirion](https://www.tirioncode.com) fix the safe problems, opens a pull request only when
SonarQube says the fix is clean, and leaves you an honest handover report in the morning.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift):
built with **Tirion**, running on **[Omega](https://github.com/future-agi/omega)**, checked by
**SonarQube Cloud**.

> Status: in development (Dec 19–23, 2026). See [`docs/STATUS.md`](docs/STATUS.md).

## What the crew does

| Agent | Job |
|---|---|
| **Scout** | Scans the target repo: SonarQube Cloud vulnerabilities and security hotspots, `osv-scanner` (vulnerable and **malicious** packages), `gitleaks` (committed secrets) |
| **Triage** | Removes duplicates and ranks findings, then decides: safe to auto-fix, needs a human, or skip |
| **Fixer** | Hands each safe finding to **Tirion** (`tirion --prompt`) on its own `lantern/*` branch |
| **Gatekeeper** | Runs tests and waits for the **SonarQube quality gate**. Green: opens a PR. Red: sends the issues back to Tirion (2 retries), then gives up and says why. **Never merges.** |
| **Night Clerk** | Writes the morning report: what was fixed, what needs you, and what went wrong |

Every step is checkpointed per finding, so if the process dies at 3 AM it carries on from
where it stopped without redoing finished work.

```
🏮 Lantern: shift handover, 06:00 IST
Quiet night, mostly. 3 fixes ready (Sonar gate green ✅), 1 needs YOU.
02:14  Heard footsteps in routes/login.js. NoSQL injection. Tirion patched it → PR #12
03:40  Found a key in config.js. Removed it from code, but it's BURNED. Rotate it today.
04:55  ❌ Tried to bump lodash twice. Tests broke both times. Gave up, sorry.
```

Design: [`docs/DESIGN.md`](docs/DESIGN.md).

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

Logs go to `runs/`, morning reports to `reports/`.

## Targets used in the hackathon

- [`yadnyeshkolte/NodeGoat`](https://github.com/yadnyeshkolte/NodeGoat): a fork of OWASP NodeGoat, a deliberately vulnerable app
- [`yadnyeshkolte/json-pretty`](https://github.com/yadnyeshkolte/json-pretty): a real project

Lantern only scans repos you own, and only opens PRs on its own branches there.

## License

Apache-2.0
