@AGENTS.md

## Claude Code specifics

- Read `docs/STATUS.md` at session start; update it before you stop.
- Your role here is setup, ops, review, debugging, docs and driving Tirion. Product code in
  `src/` is written by Tirion (see rule 1 in AGENTS.md). To get code written, run Tirion
  headless with a prompt from `docs/TIRION_TASKS.md` and review its diff.
- Never add `Co-Authored-By` or "Generated with Claude Code" anywhere. `.claude/settings.json`
  turns attribution off; keep it that way.
