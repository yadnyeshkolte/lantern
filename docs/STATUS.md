# Status: handoff log

Keep this short and current. Any agent: read first, update before you stop.

_Last updated: 2026-12-19 (Sat) IST, after Tirion install_

## Done

- Repo created (`yadnyeshkolte/lantern`, public), Node ESM project, Omega 1.5.0 packages
  installed (`@future-agi/omega-core|sdk|memory`), Omega CLI 1.5.0 installed globally.
- Agent handbook (`AGENTS.md`, `CLAUDE.md`), design, hackathon checklist, Tirion task queue.
- Scanners verified in Docker: `scripts/scan-osv.sh`, `scripts/scan-secrets.sh`.
  On NodeGoat: 368 dependency vulns incl. **MAL-2023-462 (fsevents)**, 5 committed secrets
  (redacted). Fixtures in `test/fixtures/`.
- Target fork created: `yadnyeshkolte/NodeGoat` (default branch `master`).
- CI: `.github/workflows/ci.yml` runs `npm test`.

## Next

1. Owner: connect a model provider in Tirion (see Blockers).
2. SonarQube Cloud: org `yadnyeshkolte` (free), projects `yadnyeshkolte_lantern` and
   `yadnyeshkolte_NodeGoat` imported with Automatic Analysis (done 2026-12-19). Owner: put a
   personal token in `.env` as `SONAR_TOKEN` (file exists, mode 600).
3. ✅ T0 done by Tirion (gpt-4.1 via Copilot): fixed S6505 + S7688. Recording: ~/Videos/lantern-tirion-T0-sonar-fix.mp4.
4. Tirion: T1 → T4 from `docs/TIRION_TASKS.md` (Sun Dec 20).
5. Tirion: T5 → T8 (Mon Dec 21), then **start the 6h+ run Monday night**.

## Later decisions

- README tools credit: decided 2026-12-19. README is a normal project page (no hackathon mentions)
  and ends with one line, "Built with help from Claude." Commits and PRs still carry no co-author.

- Coverage in SonarQube: Automatic Analysis does not import lcov. To show coverage, switch to
  CI-based analysis (SonarCloud GitHub Action + `SONAR_TOKEN` repo secret, Automatic Analysis
  off). Check Sonar's docs before switching.

## Tirion notes

- Copilot plan is **free_limited_copilot**. The default model `mai-code-2-flash` is rejected; use
  `--build-provider-profile github_copilot --build-base-model gpt-4.1` (works). Free Copilot has a
  small monthly chat allowance, so watch usage before a 6h run of many Fixer jobs.
- **Tirion's sandbox blocked `npm test`** (denied write to /run/containerd/containerd.sock). Fix
  before T4/T5, because the Fixer must run tests: see `permissions.shell_sandbox` in Tirion settings.

## Blockers

- Tirion 0.5.0.983 is installed (CLI `~/.local/bin/tirion` + Desktop), but `tirion doctor` says
  **no provider is configured**. Open `tirion` (or the Desktop app) and choose a model. The GitHub
  Copilot CLI is installed on this machine, so Copilot sign-in may be the quickest route.
- `tirion doctor` warns: **sandbox did not start** (sandboxed process exited 1). Check this before
  running headless Fixer jobs; it may need unprivileged user namespaces / bubblewrap.
- **No model provider on this machine** (no API keys in the env). Needed for Tirion, and
  optionally for Omega's Triage/Clerk steps (they fall back to scripted rules without one).
  Options: an API key (OpenAI/Anthropic/OpenRouter/Gemini), ChatGPT or GitHub Copilot sign-in
  inside Tirion, or Ollama (CPU only here: 14 cores, 22 GB RAM, no GPU, so slow).
