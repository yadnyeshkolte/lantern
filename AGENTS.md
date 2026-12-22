# AGENTS.md: how to work on Lantern

This file is the single source of truth for every coding agent on this repo: Tirion,
Claude Code, Codex, Antigravity, Gemini. `CLAUDE.md` only points here. Read this file,
then `docs/STATUS.md`, before you change anything.

## What Lantern is

An Omega agent crew that takes the security night shift on a repo. Each night it:
scans (SonarQube Cloud, osv-scanner, gitleaks) → triages → has **Tirion** fix the
safe findings on a branch → opens a PR **only when the SonarQube quality gate is
green** → writes an honest morning handover report. Built for the WeMakeDevs
**Night Shift** hackathon (Dec 17–23, 2026). Rules and deadlines: `docs/HACKATHON.md`.
Design: `docs/DESIGN.md`.

## Hard rules (never break these)

1. **Tirion writes the product code.** The hackathon disqualifies projects where Tirion
   isn't the main build tool. Other agents may do setup, docs, review, debugging and
   ops. They don't write `src/` features. Queue feature work in `docs/TIRION_TASKS.md`.
2. **No AI attribution in git or GitHub.** No `Co-Authored-By` trailers, no
   "Generated with …" lines in commits, PRs or issues. The author is always
   `Yadnyesh Kolte <yadnyeshkolte@gmail.com>`. The only exception is the owner-approved
   last line of README.md ("Built with help from Claude (Claude Code: reviews, docs and the demo video)."). Keep it as is; add no other credit lines.
   The README describes Lantern as a normal project: no hackathon mentions there. Check before every push:
   `git log --format='%an %ae%n%B' | grep -iE 'co-authored|claude|anthropic|generated with'`
   must print nothing.
3. **Omega packages come only from `@future-agi/*`** (`omega-core`, `omega-sdk`,
   `omega-memory`). **Never install anything from the `@omega/*` scope.** The upstream
   cookbook imports `@omega/core`; translate that to `@future-agi/omega-core`.
4. `liveOrScripted`, `createLiveModel` and `scriptedModel` are exported from
   `@future-agi/omega-core/testing`, **not** the root export. Everything else used here
   (`defineWorkflow`, `AgentWorkflowRunner`, `OmegaRuntime`, `ProviderRegistry`,
   `ToolRegistry`, `toolStep`, `agentStep`, `inputStep`, `outputStep`, `tool`,
   `CommandSubagentRunner`, `LocalSandbox`, `createShellSubagentProfile`) is in the root.
5. **Lantern never merges a PR** and never pushes to a target's default branch. It
   opens PRs on its own `lantern/*` branches only. Targets are forks, so **every**
   `gh pr create` / `gh pr list` / `gh issue` call must pass
   `--repo "$TARGET_REPO" --base "$TARGET_BRANCH"` (for example
   `--repo yadnyeshkolte/NodeGoat --base master`). Without it, gh in a fork's clone can
   target the upstream parent (OWASP). The clone step also runs `gh repo set-default "$TARGET_REPO"`.
6. **Scan only repos the owner controls**: `yadnyeshkolte/NodeGoat` (fork) and
   `yadnyeshkolte/json-pretty`. Never open PRs or issues on upstream projects (OWASP
   etc.). No active attacks on any running system: static analysis, dependency
   scanning and secret scanning only.
7. **Secrets live in `.env` (gitignored), never in code, logs or reports.** Reports
   redact secret values found by gitleaks: show file:line and rule, never the secret.
8. **Keep the SonarQube quality gate green on `main`.** Fix new issues before you push.
9. `runs/` is committed (the hackathon needs the 6-hour run log). `state/` is not.

## Commands

```sh
npm install                 # Node >= 22.18
npm test                    # node --test (test/*.test.js)
npm run shift               # start a night shift (src/shift.js)
npm run scan:osv -- <dir>   # osv-scanner in Docker
npm run scan:secrets -- <dir>  # gitleaks in Docker
```

Model for Omega's LLM steps, set in `.env`:
- Hosted: `OMEGA_LIVE_MODEL=openai:gpt-4o-mini` plus that vendor's key variable.
- Local Ollama: `OMEGA_LIVE_MODEL=openai-compatible:qwen2.5-coder:7b` and
  `OMEGA_LIVE_BASE_URL=http://localhost:11434/v1`.
- Unset: the scripted (deterministic) model. Every LLM step must still work this way,
  so a missing key never kills a 6-hour run.

Driving Tirion headless (this is what the Fixer agent does):
`tirion --prompt "<task>" --cd <worktree> --build-provider-profile openai_codex --build-base-model gpt-6.2-sol --reasoning-effort high --format result-json --timeout 900 --prompt-permission-mode fail-on-ask`
The Fixer uses `TIRION_PROVIDER_PROFILE`, `TIRION_MODEL` and `TIRION_REASONING_EFFORT`,
with the defaults shown above. Always pass the flags: the worktree is a different Tirion workspace,
so this repo's workspace default (`codex-luna`) does not apply there. Tirion uses only ChatGPT/Codex
(`openai_codex`) or, as a backup, Copilot (`github_copilot`, model `gpt-4.1`). **Never the
`claude_code` provider.**
Exit codes: 0 done, 1 failed, 75 provider connection lost (safe to retry),
130/143 cancelled or timeout.

## Conventions

- ESM JavaScript (`"type": "module"`), Node built-ins first, no TypeScript build step.
- Every side effect (branch, push, PR, issue, Discord post) is **idempotent**: check
  whether it already exists before creating it. This is what makes the pull-the-plug
  test pass.
- Checkpoint key = finding fingerprint + step name. A restarted process must never
  redo a step recorded as done.
- Write state atomically: write `file.tmp`, then rename it.
- Log every step as one JSON line to `runs/<shift-id>.jsonl` with an ISO timestamp.
- Tests: `node:test` + `node:assert/strict`, in `test/`. Scanners and GitHub are faked
  in tests. Tests never hit the network.
- Commit messages: imperative, short subject, body explains why. No attribution trailers.

## Handoff protocol (any agent, every session)

1. Read `docs/STATUS.md` first.
2. When you stop, update `docs/STATUS.md`: what you did, what's next, blockers, the
   date (IST). Keep it short and current. Delete stale lines; don't append forever.
3. Record decisions that aren't obvious from the code in `docs/DECISIONS.md`.
