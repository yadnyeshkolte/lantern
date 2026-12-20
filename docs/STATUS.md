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

- **Model (2026-12-20):** Tirion in this repo runs **OpenAI Codex `gpt-6-luna`** (lightest ChatGPT
  plan model, reasoning effort medium) through the owner's ChatGPT sign-in. It is the default for
  this workspace only, set in Tirion's workspace-local settings
  (`~/.tirion/workspaces/lantern-*/config/local-settings.toml`, profile `codex-luna`), so plain
  `tirion --prompt ...` in `~/lantern` uses it. For a harder task, add
  `--build-provider-profile openai_codex --build-base-model gpt-6.2-sol`.
- Backups: GitHub Copilot (free plan; only `gpt-4.1` works there, the default `mai-code-2-flash`
  is rejected) and `claude_code` (the owner's Claude Pro via Claude Code; shares limits with
  the owner's own Claude use).

## Blockers

- **Tirion's sandbox fails to start, so every sandboxed command fails** (T0's `npm test` included):
  `bwrap: Can't mkdir parents for /run/containerd/containerd.sock: Permission denied`. Cause:
  Tirion masks container sockets, and bubblewrap cannot bind over a file whose parent folder is
  not listable (`/run/containerd` is `drwx--x--x root`). Reproduced outside Tirion with
  `bwrap --unshare-user --ro-bind / / --dev /dev --ro-bind /dev/null /run/containerd/containerd.sock true`.
  Fix (owner runs it, needs sudo): `sudo chmod 755 /run/containerd`; it resets on reboot or
  containerd restart, so make it stick with a containerd systemd drop-in once it is confirmed.
  Check with `tirion doctor | grep "sandbox · start"`. Needed before T4/T5 (Fixer runs tests).

