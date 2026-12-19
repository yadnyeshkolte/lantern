# Status: handoff log

Keep this short and current. Any agent: read first, update before you stop.

_Last updated: 2026-12-19 (Sat) IST_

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

1. Owner: install Tirion and connect a model provider (see Blockers).
2. Owner: finish SonarQube Cloud import for `lantern` and `NodeGoat` (Automatic Analysis),
   create `SONAR_TOKEN`, put it in `.env`.
3. Tirion: T1 → T4 from `docs/TIRION_TASKS.md` (Sun Dec 20).
4. Tirion: T5 → T8 (Mon Dec 21), then **start the 6h+ run Monday night**.

## Later decisions

- Coverage in SonarQube: Automatic Analysis does not import lcov. To show coverage, switch to
  CI-based analysis (SonarCloud GitHub Action + `SONAR_TOKEN` repo secret, Automatic Analysis
  off). Check Sonar's docs before switching.

## Blockers

- **Tirion not installed yet**: the installer needs the owner's approval to run:
  `curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`
- **No model provider on this machine** (no API keys in the env). Needed for Tirion, and
  optionally for Omega's Triage/Clerk steps (they fall back to scripted rules without one).
  Options: an API key (OpenAI/Anthropic/OpenRouter/Gemini), ChatGPT or GitHub Copilot sign-in
  inside Tirion, or Ollama (CPU only here: 14 cores, 22 GB RAM, no GPU, so slow).
- **Open decision**: the hackathon asks for other AI tools to be listed in the README. The
  owner's rule is no AI attribution in repos. The owner decides before submission.
