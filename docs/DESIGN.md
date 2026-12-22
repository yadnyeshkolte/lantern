# Lantern: design

> A night guard for your codebase. It walks the repo while you sleep, fixes what it
> safely can, and leaves an honest handover note at dawn.

## Goal in one line

Every night: find the security problems in a repo, have Tirion fix the safe ones on a
branch, let only SonarQube-approved fixes become PRs, and tell the developer in the
morning exactly what was done, what failed, and what needs a human.

## The crew (five Omega agents with clear roles)

```
            ┌────────┐  findings   ┌────────┐  fix queue  ┌───────┐  branch  ┌────────────┐
 cron ────▶ │ Scout  │ ──────────▶ │ Triage │ ──────────▶ │ Fixer │ ───────▶ │ Gatekeeper │
            └────────┘             └────────┘             └───────┘ ◀─────── └────────────┘
                 │                      │ needs-human         ▲   sonar issues   │ PR (gate green)
                 │                      ▼                      └─────────────────┘ or give up
                 └────────────────▶ ┌─────────────┐ ◀──────────────────────────────┘
                                    │ Night Clerk │ ──▶ Discord · GitHub issue · reports/*.html
                                    └─────────────┘
```

| Agent | Input → output | Model? |
|---|---|---|
| **Scout** | target repo → normalized `Finding[]` from SonarQube Cloud API (vulnerabilities + security hotspots), osv-scanner (CVE + `MAL-` malicious packages), gitleaks (secrets); optional ClamAV on build artifacts | no |
| **Triage** | findings + ledger → dedupe, rank, classify `auto-fix` / `needs-human` / `skip` with a one-line reason | LLM (scripted fallback = rule table) |
| **Fixer** | one `auto-fix` finding → commits on `lantern/<fingerprint8>` via `tirion --prompt` (Omega `CommandSubagentRunner`, cookbook 52) | Tirion |
| **Gatekeeper** | branch → run tests → push → wait for SonarQube PR analysis → gate green: open PR (idempotent). Gate red: feed the Sonar issues back to Fixer, max **2** retries, then `gave-up` | no |
| **Night Clerk** | ledger + run log → morning report (patrol log in a night-guard voice, honest failures section) | LLM (scripted fallback = template) |

### Classification rules (Triage, deterministic floor)

- `needs-human` always: leaked secrets (the key must be **rotated**: Lantern removes it from
  code but says loudly that it is burned), auth/crypto design issues, anything touching
  more than 3 files, major-version dependency bumps.
- `auto-fix` candidates: patch/minor dependency bumps with a fixed version, SonarQube
  vulnerabilities with a known local fix (SQL/NoSQL injection → parameterize, XSS →
  encode, weak hash → strong hash, missing cookie flags, eval of input, path traversal).
- `skip`: LOW severity hotspots, already-open PR for this fingerprint, test-only code.

## State, checkpoints and the pull-the-plug test

- **Finding fingerprint** = sha256(`tool|ruleId|file|normalizedLine|package@version`),
  first 16 hex chars. It is the checkpoint key and the branch name suffix.
- **Ledger** `state/ledger.json` (atomic write-then-rename): per fingerprint:
  `{status, steps: {fix, test, push, gate, pr}, attempts, prUrl, reason, firstSeen, lastSeen}`.
- Per-finding work runs as an Omega workflow (`defineWorkflow` + `AgentWorkflowRunner`,
  cookbook 39). Its `workflow.checkpointed` events are saved to
  `state/checkpoints/<fingerprint>.json`. On start, any finding with a checkpoint is
  **resumed** (`runner.resume`), never restarted.
- Side effects are idempotent (cookbook 42):
  - branch exists → reuse it
  - `gh pr list --head lantern/<fp>` returns a PR → record it, don't open another
  - one report issue per shift id
- Demo: `kill -9` while Tirion is working on finding 4/9. On restart the log shows
  `skip fp=… (done)` for 1–3 and `resume fp=… at step=fix` for 4.

## The 6-hour unattended run

`src/shift.js --hours 7` runs patrol cycles: a full Scout pass, then the queue drains,
then a re-scan every 30 minutes to pick up new commits and retry `retry-later` items.
It writes a heartbeat line every 5 minutes so the log proves continuous operation. It
caps LLM spend per patrol and per shift (`MAX_TIRION_RUNS_PER_PATROL`,
`MAX_TIRION_RUNS_PER_SHIFT`, and a timeout on each call). Retries spend a slot;
resuming the gate after a completed fix does not. Exit code 75 from Tirion means
the provider dropped the connection: back off and retry.

## Morning report (Best Morning Report bonus)

Written to `reports/<shift-id>.md` and `reports/<shift-id>.html`, posted as a GitHub issue on the
lantern repo (label `morning-report`), and to Discord when `DISCORD_WEBHOOK_URL` is set.
Shape:

```
🏮 Lantern: shift handover, 06:00 IST
Quiet night, mostly. 3 fixes ready (Sonar gate green ✅), 1 needs YOU.

02:14  Heard footsteps in routes/login.js. NoSQL injection. Tirion patched it, gate green → PR #12
03:40  Found an AWS key in config.js. Removed it from code, but the key is BURNED. Rotate it today.
04:55  ❌ Tried to bump lodash twice. Tests broke both times. Gave up, sorry.

Patrolled 6h 12m · 9 findings · 3 fixed · 1 for you · 2 failed · 3 skipped (low risk)
```

Rule: the ❌ section is never hidden. Honesty is part of the score.

## Targets

- `yadnyeshkolte/NodeGoat`: fork of OWASP NodeGoat, deliberately vulnerable, plenty of
  findings for a 6-hour run.
- `yadnyeshkolte/json-pretty`: a real project, which shows "a real team would run this".

Both targets are analysed by SonarQube Cloud too, so Scout reads their Sonar issues.
The **lantern** repo itself must keep a green quality gate on `main`.

## Scoring map (why each piece exists)

| Scorecard line | Points | Lantern feature |
|---|---|---|
| Tirion + SonarQube | 25 | Tirion builds Lantern; Fixer uses Tirion; Sonar issues fixed in visible commits |
| Omega | 25 | 5 roles with handoffs, per-finding checkpoints, 6h+ log |
| Work together | 20 | "Best": every change goes through Tirion, and no PR without a green Sonar gate |
| Real team | 20 | never merges, honest needs-human lane, real repo target |
| Demo | 10 | 3-minute script in `docs/HACKATHON.md` |
