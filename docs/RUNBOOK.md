# Lantern runbook

## You need

- Node.js 22.18+, npm dependencies installed, Git, GitHub CLI (`gh`) authenticated, and an owned target repo.
- Copy `.env.example` to `.env`; configure credentials and optional services. Never commit `.env`.
- Optional: Docker for osv-scanner/gitleaks and a configured Omega model. Without model credentials the scripted fallback is used.

## Start a night

Run `npm run shift -- --hours 7`. To keep the machine awake, wrap the command with `systemd-inhibit --what=sleep:idle:handle-lid-switch`. Lantern patrols periodically, so leave the process running.

## Log lines

Logs are JSONL in `runs/<shift-id>.jsonl`, each with an ISO timestamp. `shift-start` starts a new shift; `shift-resume` reuses its saved state. `patrol` records scan and queue counts. `skip` means an item was already handled or not eligible; `run` starts finding work; `resume` continues checkpointed work at its next step. `fix` records the fix outcome; `gate` records the SonarQube/test/PR gate outcome; `covered` means another finding's fix addressed it. `cap-reached` means the configured Tirion run limit was reached. `heartbeat` proves the process is alive. `patrol-error` and `finding-error` record recoverable errors.

## Stop and resume

Ctrl+C or SIGTERM stops cleanly after the current step. `kill -9` is abrupt; completed workflow steps are checkpointed. Restart with the same `--shift-id` to resume instead of starting a duplicate shift. Do not delete state while a shift is active.

## Where things live

- `state/ledger.json`: finding statuses and completed steps.
- `state/checkpoints/`: workflow checkpoints used for resume.
- `state/shifts/`: shift timing and counters.
- `state/worktrees/`: fixer worktrees.
- `runs/`: JSONL shift logs.
- `state/locks/`: PID locks for shifts and requeue. Dead process locks are ignored on restart.
- `reports/`: Markdown, HTML, and optional audio keyed by shift ID.

## Morning report

Lantern writes `reports/<shift-id>.md` and `reports/<shift-id>.html`, creates an issue on `REPORT_REPO`, and can post to Discord with a voice note when configured. Use a distinct `--shift-id` for each separate shift on the same day; reuse that ID only to resume it.

## Requeue a fix

After reviewing a bad PR, stop the shift and run `npm run requeue -- --reason "why the fix needs rework" <fp> [<fp>...]`.
Use either the 8-character prefix or all 16 characters. The command archives old checkpoints and resets the ledger for those findings; it does not close PRs or delete branches. Close an unwanted PR separately if it must not be reused. The next Tirion fix receives the reason as feedback.

## `.env` settings

- `TARGET_REPO`: owned repo to patrol (default `yadnyeshkolte/NodeGoat`).
- `TARGET_BRANCH`: target base branch (default `master`).
- `TARGET_TEST_COMMAND`: optional test command run in each target worktree.
- `SONAR_HOST_URL`: SonarQube Cloud URL.
- `SONAR_TOKEN`: SonarQube API token.
- `SONAR_ORGANIZATION`: SonarQube organization key.
- `SONAR_TARGET_PROJECT_KEY`: Sonar project key for the target.
- `GITHUB_TOKEN`: optional GitHub token; otherwise `gh` authentication is used.
- `REPORT_REPO`: repo receiving the morning-report issue.
- `OMEGA_LIVE_MODEL`: optional model identifier; empty uses scripted fallback.
- `OMEGA_LIVE_BASE_URL`: optional compatible model API base URL.
- `OMEGA_LIVE_API_KEY`: optional model API key.
- `DISCORD_WEBHOOK_URL`: optional Discord webhook.
- `REPORT_AT`: local report boundary time (default `06:00`).
- `TZ`: report timezone (default `Asia/Kolkata`).
- `MAX_TIRION_RUNS_PER_SHIFT`: maximum Tirion runs per shift.
- `MAX_TIRION_RUNS_PER_PATROL`: maximum Tirion runs per patrol (default `2`). Override with `--max-per-patrol`; `--once` only applies this cap when the flag is supplied. `patrol-cap` records when that patrol's budget is spent; gate-only resumes do not use a slot.
- `TIRION_TIMEOUT_SECONDS`: timeout for each Tirion invocation.
- `PATROL_INTERVAL_MINUTES`: delay between patrols.
- `HEARTBEAT_MINUTES`: heartbeat interval.
- `VOICE_NOTE`: set to `off` to disable the report voice note.
- `REPORT_VOICE`: edge-tts voice used for the voice note.

## Troubleshooting

- SonarQube gate pending: allow PR analysis time, then restart with the same shift ID to retry eligible work.
- Tirion exit 75 means the provider connection dropped; it is safe to retry later.
- `gave-up` means the fix/gate retry limit (two rounds) was exhausted; inspect the report and handle it manually.
- To clean stale Git worktree metadata, use `git worktree prune` from the target repository after confirming no active shift uses those worktrees.
