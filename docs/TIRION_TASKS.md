# Tirion task queue

Tirion writes Lantern's product code (hackathon rule). Run these **in order**, one per
Tirion session, from the repo root. Paste a task into Tirion (desktop or `tirion`), or
run it headless:

```sh
tirion --prompt @docs/tirion/T1.txt --format result-json --timeout 1800
```

After each task: `/review`, run `npm test`, commit (no attribution trailers), push, and
check that the SonarQube gate is still green. Tick the box and note it in `docs/STATUS.md`.

Every prompt assumes Tirion has read `AGENTS.md` and `docs/DESIGN.md`. Start each one with
"Read AGENTS.md and docs/DESIGN.md first. Plan, then build."

---

## [x] T0: fix the first SonarQube issues (record this for the demo)

> Read AGENTS.md first. SonarQube Cloud reports two open issues on this repo: (1) VULNERABILITY
> githubactions:S6505 in .github/workflows/ci.yml line 20, where `npm ci` runs without
> `--ignore-scripts`, so dependency lifecycle scripts can run in CI; (2) CODE_SMELL shell:S7688 in
> scripts/scan-secrets.sh line 14: use `[[` instead of `[`. Fix both with the smallest change, keep
> CI working (`npm test` must still pass), and explain each fix in one line.

---

## [x] T1: ledger, log, config (the crash-safe spine)

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/config.js` (load `.env` with `process.loadEnvFile` if present, export a frozen config
> object with defaults for every variable in `.env.example`), `src/log.js` (`createRunLog(shiftId)`
> appends one JSON line per event to `runs/<shiftId>.jsonl` with ISO timestamp, level, agent, event,
> fingerprint and data, and mirrors a short human line to stdout) and `src/ledger.js` (the ledger from
> DESIGN.md in `state/ledger.json`: `fingerprint(finding)`, `upsertFinding`, `markStep(fp, step, result)`,
> `isStepDone(fp, step)`, `list({status})`. Write atomically with tmp file + rename). Add
> `test/ledger.test.js` proving that a ledger reloaded from disk keeps step state, that fingerprints
> are stable, and that a half-written tmp file never corrupts the ledger. Use only Node built-ins.

## [x] T2: Scout and scanners

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/scanners/sonar.js` (SonarQube Cloud Web API with `SONAR_TOKEN` bearer auth:
> `/api/issues/search?componentKeys=<key>&types=VULNERABILITY&resolved=false` and
> `/api/hotspots/search?projectKey=<key>&status=TO_REVIEW`, paginated), `src/scanners/osv.js`
> (runs `scripts/scan-osv.sh <dir>` and parses osv-scanner JSON; mark `MAL-` ids as malicious),
> `src/scanners/gitleaks.js` (runs `scripts/scan-secrets.sh <dir>`, parses the JSON report, and
> **never keeps the secret value**, only file, line, rule), and `src/agents/scout.js` that
> runs all three and returns normalized findings `{tool, ruleId, severity, title, file, line,
> package, version, fixedVersion, url}` with fingerprints. Each scanner fails soft: an error
> becomes a `scanner-error` event in the run log, not a crash. Tests use recorded JSON fixtures in
> `test/fixtures/`, no network.

## [x] T2b: fix the Scout bugs found in review (record this)

> Read AGENTS.md first. Review of T2 against a real NodeGoat scan found three bugs. Fix them with the
> smallest change and add a test for each, using only the fixtures in test/fixtures/ (no network):
> (1) src/scanners/osv.js emits one finding per alias, so one vulnerability shows up 2-3 times
> (512 findings instead of about 368). Emit ONE finding per vulnerability id in
> `package.vulnerabilities`, with `aliases` as an array field; take title, fixedVersion and url from
> that same vulnerability (not from vulnerabilities[0]); severity from the group that lists its id;
> MAL- ids stay severity MALICIOUS. Report `file` relative to the scanned repo: osv-scanner runs in
> Docker with the repo at /src, so strip a leading `/src/`.
> (2) Sonar findings keep the project key in `file` ("yadnyeshkolte_NodeGoat:app/routes/x.js").
> Strip everything up to and including the first ':' so `file` is the repo path.
> (3) src/agents/scout.js has its own findingFingerprint that differs from fingerprint() in
> src/ledger.js. Delete it and use the ledger's fingerprint() (DESIGN.md: tool|ruleId|file|
> normalizedLine|package@version, where normalizedLine is the line number or ''), so the Scout and
> the ledger always agree. Run npm test at the end.

## [x] T3: Triage agent on Omega

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/model.js`: if `OMEGA_LIVE_MODEL` is set use `createLiveModel` from
> `@future-agi/omega-core/testing`, otherwise a `scriptedModel` whose turns apply the deterministic
> rule table from DESIGN.md. Create `src/agents/triage.js`: an Omega agent spec (id `triage`, no
> tools) run through `OmegaRuntime` with the findings as input, returning JSON
> `{fingerprint, decision: auto-fix|needs-human|skip, reason}` per finding. Validate the model output;
> if it is invalid, fall back to the rule table and log `triage-fallback`. Already-decided
> fingerprints in the ledger are not re-triaged. Tests run with the scripted model.
>
> Omega API notes (checked against @future-agi/omega-core 1.5.0 on this machine):
> `import { OmegaRuntime } from '@future-agi/omega-core'` and
> `import { functionModel, createLiveModel } from '@future-agi/omega-core/testing'`.
> `functionModel({ id: 'triage-rules', respond: (request) => string })` is a scripted model whose reply
> is computed; the user text is `request.messages.at(-1).content`. `createLiveModel(process.env.OMEGA_LIVE_MODEL)`
> returns a provider whose `id` is that same spec string. Run it with:
> `const rt = new OmegaRuntime(); rt.providers.register(model);`
> `const out = await rt.run({ id: 'triage', name: 'Triage', instructions, model: model.id }, { input });`
> and the reply text is `out.content`. Send the findings as JSON in `input` (only fingerprint, tool,
> ruleId, severity, title, file, package, version, fixedVersion; never secret values) and ask for a
> JSON array. A malicious package (severity MALICIOUS) is needs-human (remove it, do not bump it).
> `upsertFinding` each finding first (markStep throws on an unknown fingerprint), then record each
> decision with the ledger's `markStep(fp, 'triage', {decision, reason})` and skip
> fingerprints where `isStepDone(fp, 'triage')` is already true. Run npm test at the end.

## [x] T4: Fixer (Tirion as an Omega CLI subagent)

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/agents/fixer.js`. For one auto-fix finding: create or reuse a git worktree at
> `state/worktrees/<fp8>` on branch `lantern/<fp8>` from the target's default branch, then run Tirion
> through Omega's `CommandSubagentRunner` with `createShellSubagentProfile({command: "tirion",
> args: ["--prompt", <task>, "--cd", <worktree>, "--format", "result-json", "--timeout", "900",
> "--prompt-permission-mode", "fail-on-ask"]})` (see Omega cookbook 52). The task text names the
> finding, file, line and rule, demands the smallest safe fix, tests if the repo has them, and no
> unrelated changes. Commit with a message `fix(security): <title> [lantern <fp8>]`. Map exit
> codes: 0 → fixed, 75 → retry-later, other → failed with stderr tail. Make the command
> injectable so tests use a fake CLI script instead of real Tirion.
>
> Notes (checked against @future-agi/omega-core 1.5.0 on this machine):
> `import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox } from '@future-agi/omega-core'`.
> `const result = await new CommandSubagentRunner().run({ profile, task, sandbox: new LocalSandbox({ root: worktree }), cwd: worktree })`
> runs `profile.command` with `profile.args`; `task` arrives on the child's stdin. The result has
> `status`, `exitCode`, `stdout`, `stderr`, `timedOut`, `durationMs`. Pass the task text inside the
> args as well (`--prompt <task>`), since tirion reads the prompt from its arguments.
> Signature: `fixFinding(finding, { repoDir, baseBranch, command = 'tirion', log })` where `repoDir` is
> a local clone of the target repo; create the worktree with `git -C <repoDir> worktree add` (reuse it
> and its branch if they already exist). Always add `--build-provider-profile openai_codex
> --build-base-model gpt-6-luna` to the tirion args (AGENTS.md: never the claude_code provider).
> If tirion exits 0 but `git status --porcelain` in the worktree is empty, the result is
> `no-change`, not `fixed`. Commit with `git -C <worktree> commit -am`-style plain git (new files
> added too); never push (pushing is the Gatekeeper's job, T5). Record the outcome with the ledger's
> `markStep(fp, 'fix', {...})` and skip findings whose 'fix' step is already done. Tests: create a
> temp git repo, use a fake CLI script that edits a file and exits 0 / 75 / 1, and check branch,
> commit message, result mapping and the skip. Run npm test at the end.

## [x] T4b: fix the Fixer problems found in a live NodeGoat run (record this)

> Read AGENTS.md first. A live run of src/agents/fixer.js on NodeGoat (Sonar jssecurity:S5131, XSS in
> app/routes/research.js:27) showed three problems. Fix them with the smallest change and extend
> test/fixer.test.js (fake CLI, temp git repos, no network):
> (1) Tirion made the right one-line fix, but the task text told it to run the repo's tests, and
> NodeGoat's `npm test` cannot run in a bare worktree (no node_modules, needs MongoDB), so Tirion
> exited 1 ("check still fails") and the Fixer said `failed`. Change the task text: do NOT run the
> project's test suite or install dependencies (the Gatekeeper and SonarQube verify the change);
> check changed JavaScript files with `node --check <file>`; keep the fix to the named file unless
> the fix truly needs an import elsewhere; no formatting or unrelated edits.
> (2) `retry-later` and `failed` outcomes are recorded with markStep, which marks the step done, so
> those findings are never retried. Only `fixed` and `no-change` may complete the 'fix' step. For
> the others store the attempt in the ledger under the finding (e.g. upsertFinding with
> `fixAttempts` incremented and `lastFixError`) and stop retrying after 2 attempts (then complete
> the step with status `gave-up`).
> (3) The worktree is created inside the target clone (`<repoDir>/state/worktrees/<fp8>`). Create it
> in Lantern's own state folder instead: `state/worktrees/<fp8>` resolved from the Lantern repo root
> (`new URL('../../state/worktrees/', import.meta.url)`), with an optional `worktreeRoot` option for
> tests. Also: if Tirion already committed, a clean `git status` does not mean no change; compare
> HEAD with the base branch before deciding `no-change`. Run npm test at the end.

## [x] T5: Gatekeeper and the SonarQube gate

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/agents/gatekeeper.js`: run the target's tests if present, push the branch, then
> poll SonarQube Cloud `/api/qualitygates/project_status?projectKey=<key>&branch=lantern/<fp8>`
> (or `pullRequest=` once a draft PR exists) until OK/ERROR or a 20-minute timeout. Green →
> open the PR with `gh pr create --repo $TARGET_REPO --base $TARGET_BRANCH` **only if
> `gh pr list --repo $TARGET_REPO --head lantern/<fp8>` is empty**; record the URL. Every gh call
> passes `--repo $TARGET_REPO` explicitly, because targets are forks and gh may otherwise pick the upstream parent. Red → collect the new Sonar issues on that branch and return them so the workflow
> sends them back to the Fixer (max 2 retries), then mark `gave-up` with the reason. Never merge.
>
> Notes (checked on this machine and against SonarQube Cloud, 2026-12-20):
> - The NodeGoat target uses SonarQube Cloud **Automatic Analysis**: pull requests are analysed on
>   their own when opened or updated; there is no scanner to run. So the flow is: push the branch →
>   open a **draft** PR (idempotent: reuse the one `gh pr list --repo $TARGET_REPO --head <branch>
>   --state open --json number,url,isDraft` returns) → poll
>   `GET $SONAR_HOST_URL/api/qualitygates/project_status?projectKey=$SONAR_TARGET_PROJECT_KEY&pullRequest=<n>`
>   with `Authorization: Bearer $SONAR_TOKEN` every 30 s up to 20 min. A 404 or status `NONE` means
>   "not analysed yet", keep polling. `OK` → `gh pr ready <n> --repo $TARGET_REPO`, record the URL,
>   outcome `opened`. `ERROR` → fetch
>   `/api/issues/search?componentKeys=<key>&pullRequest=<n>&resolved=false` (keep only rule,
>   message, component, line; strip the `<key>:` prefix from component) and return outcome
>   `gate-failed` with those issues; leave the PR as a draft. Timeout → outcome `retry-later`.
> - Tests: NodeGoat's `npm test` needs MongoDB and installed deps, so run `TARGET_TEST_COMMAND`
>   (new optional config key) in the worktree only when it is set; otherwise run `node --check` on
>   every changed `.js` file (`git diff --name-only <base>...HEAD`). A failure → outcome
>   `tests-failed`, no push.
> - Push with `git -C <worktree> push origin <branch>` (git auth is the gh credential helper over
>   HTTPS). Before pushing, refuse unless the branch starts with `lantern/`, is not
>   `$TARGET_BRANCH`, and `git remote get-url origin` is `https://github.com/$TARGET_REPO(.git)`.
>   Never force-push, never merge, never touch the upstream parent repo.
> - PR title = the fix commit subject; body names the finding, rule, file:line, Sonar link
>   `https://sonarcloud.io/project/issues?id=<key>&pullRequest=<n>`, and says it was opened by
>   Lantern's night shift and needs a human review. No AI-assistant attribution lines.
> - Signature: `gatekeep(finding, { worktree, baseBranch, log, exec, fetch, sleep, config })`
>   where `exec(cmd, args, {cwd})` runs git/gh/test commands and resolves `{stdout, stderr,
>   code}`; inject fakes in tests (no network, no real gh). Record the outcome in the ledger with
>   markStep(fp, 'gate', ...) only for `opened` and `gave-up`; for `gate-failed` / `retry-later`
>   / `tests-failed` keep the step open and store `gateAttempts` and `lastGateIssues` on the
>   finding (upsertFinding); after 2 failed gate attempts complete the step as `gave-up` and close
>   the draft PR with a comment giving the reason (`gh pr close <n> --repo ... --comment ...`).
> - Add `TARGET_TEST_COMMAND` to `src/config.js` and `.env.example` (empty default). Tests in
>   `test/gatekeeper.test.js`: green path opens and marks ready once; second run reuses the PR;
>   red path returns issues; timeout gives retry-later; the remote guard refuses a wrong origin.
>   Run npm test at the end.

## [x] T6: per-finding Omega workflow with checkpoints

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/workflow.js`: an Omega `defineWorkflow` per finding with steps
> `input → fix → gate → (retry fix ≤ 2) → record → final`, run by `AgentWorkflowRunner` whose
> `onEvent` saves every `workflow.checkpointed` event atomically to
> `state/checkpoints/<fp>.json` (cookbook 39). `runOrResume(finding)` resumes from a saved
> checkpoint and otherwise starts fresh. Add `test/restart.test.js`: spawn a child that runs a
> workflow with a fake Tirion that hangs, SIGKILL it during `fix`, resume in the test process,
> and assert finished steps ran exactly once.
>
> Notes (checked against @future-agi/omega-core 1.5.0 on this machine with a real kill -9):
> - `import { OmegaRuntime, AgentWorkflowRunner, defineTool } from '@future-agi/omega-core'`.
>   There is no need for `defineWorkflow`; a plain object works:
>   `{ id: 'finding', name: 'finding', nodes: [{id:'input',kind:'input'}, {id:'fix',kind:'tool',config:{tool:'fix'}}, {id:'gate',kind:'tool',config:{tool:'gate'}}, {id:'record',kind:'tool',config:{tool:'record'}}, {id:'final',kind:'output'}], edges: [{id:'e1',source:'input',target:'fix'}, ...] }`.
> - Steps are tools: `rt.tools.register(defineTool({ name: 'fix', description: '...', inputSchema: { type: 'object' }, async execute(input) { ... return jsonValue; } }))`.
>   A tool node's `input` is the previous node's tool-result envelope, so build the tools per finding
>   (closures over the finding and the options) and ignore `input`. Return plain JSON.
> - `new AgentWorkflowRunner({ runtime: rt, onCheckpoint: (cp) => save(cp) })`; `onCheckpoint` gets
>   `{ phase: 'after_superstep'|'waiting'|'failed'|'finished', completedNodeIds, ... }` after every step.
>   Save it atomically (tmp + rename) to `state/checkpoints/<fp>.json` (resolve from the Lantern repo
>   root, like the worktrees). `runner.run(wf, { input: { fingerprint } })` starts;
>   `runner.resume(wf, { input: { fingerprint } }, { checkpoint })` continues: completed steps are not
>   run again, the step that was cut off runs again. Omega warns OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT
>   ("tool calls re-run on resume"): that is expected, because fixFinding and gatekeep are already
>   idempotent through the ledger and gh PR reuse. A checkpoint with phase `finished` means: skip.
> - Keep the graph linear (input → fix → gate → record → final). Do not build the retry loop into
>   the graph: fixFinding and gatekeep already keep their steps open with attempt counters, so a
>   finding whose fix or gate did not finish is simply run again on the next patrol (T8). When the
>   gate returns `gate-failed`, the `gate` tool passes `lastGateIssues` to the next fix attempt by
>   storing them on the finding; extend fixFinding's task text to list those Sonar issues when present.
>   The `record` step marks the finding's overall status in the ledger (`pr-opened`, `gave-up`,
>   `pending`) with the PR URL.
> - API: `runOrResume(finding, { repoDir, baseBranch, fix = fixFinding, gate = gatekeep, log })`,
>   with fix/gate injectable for tests. The worktree path comes from the Fixer's result
>   (add `worktree` to fixFinding's returned outcome if it is missing).
> - test/restart.test.js: a child script (test/fixtures/restart-child.mjs) runs runOrResume with a
>   fake `fix` that appends to a calls file then hangs; the test waits until the fix has started,
>   SIGKILLs the child, then resumes in-process with a fast fake and asserts `input` was not re-run,
>   `fix` ran twice (cut off once), `gate` and `record` once, and a third call is `skipped`.
>   Use a temp state folder (make the checkpoint folder injectable). Run npm test at the end.

## [x] T6b: fix the four review bugs in the checkpoint workflow (record this)

> Read AGENTS.md first. Review of T6 found four bugs that would break a long night shift. Fix them
> with the smallest changes and add tests (fake fix/gate, temp state folder, no network):
> (1) src/agents/fixer.js: the task text now says `Rule: ${finding.rule}`, but findings carry
> `ruleId`, so Tirion is told "Rule: unknown". Put back `finding.ruleId`.
> (2) The Sonar feedback loop never runs. When the gate fails, the 'fix' step is already done
> (status fixed), so the next fix attempt is `skipped` and the same commit goes to the gate again
> until gave-up. Add `reopenStep(fp, step)` to src/ledger.js (sets the step to not done, keeps its
> last result as `previous`). When gatekeep returns `gate-failed`, the workflow's gate step reopens
> 'fix' and 'gate'. fixFinding must read `lastGateIssues` (and attempts) from the ledger entry
> (`list()` or a new `getFinding(fp)`), not only from the in-memory finding object, since the shift
> passes fresh Scout findings. Cap: the existing gateAttempts ≥ 2 → gave-up still ends it.
> (3) A finished checkpoint means skip forever, even when the record step said `pending`
> (gate-failed, retry-later, tests-failed). In runOrResume: if the checkpoint phase is `finished`,
> skip only when the ledger status of the finding is final (`pr-opened` or `gave-up`); otherwise
> delete the checkpoint and start a fresh run.
> (4) On resume after a kill during `gate` (or later), the fix tool is not run again, so
> `fixResult` is undefined and gatekeep gets `worktree: undefined` and throws. Export
> `worktreeFor(fp, worktreeRoot?)` from fixer.js (the same path fixFinding uses) and have the gate
> step always use it. Add a restart test that kills during `gate` and resumes.
> Run npm test at the end.

## [x] T7: Night Clerk and the morning report

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/agents/clerk.js` and `src/report/`: build the morning report from the ledger and
> `runs/<shift>.jsonl` exactly in the shape of DESIGN.md (night-guard patrol log with IST times,
> ✅ fixed with PR links and gate status, ⚠️ needs you, ❌ failed with honest reasons, stats). Write
> `reports/<date>.md` and a self-contained dark-themed `reports/<date>.html`, open or update one
> GitHub issue per shift (label `morning-report`) via `gh`, and POST to `DISCORD_WEBHOOK_URL` when it's
> set. Use the LLM only to phrase the patrol-log lines, with the template as fallback. Never print
> secret values.
>
> Notes (checked on this machine, 2026-12-20):
> - Ledger entries (`list()` from src/ledger.js) look like `{fingerprint, tool, ruleId, title, severity,
>   file, line, package, version, fixedVersion, aliases, status?, prUrl?, gateAttempts?,
>   lastGateIssues?, fixAttempts?, lastFixError?, steps: {triage:{done,result:{decision,reason},
>   completedAt}, fix:{done,result:{status,commit},completedAt}, gate:{done,result:{status,url,number}},
>   ...}}`. A real NodeGoat ledger has ~400 entries, 220 of them needs-human, so group and cap.
> - Run log: `runs/<shift>.jsonl`, one JSON per line `{timestamp, level, agent, event, fingerprint,
>   data}` (src/log.js). It may be missing; then use the ledger steps' `completedAt` times.
> - Sections, in this order, always all present (an empty one says so, e.g. "No failures tonight"):
>   1. Header + one-line summary (as in DESIGN.md).
>   2. Patrol log: one line per event of this shift (fix/gate outcomes, scanner errors), IST HH:MM
>      via `Intl.DateTimeFormat('en-GB', {timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit'})`.
>   3. ✅ Fixed: steps.gate.result.status `opened` (or status `pr-opened`): title, file:line, PR link,
>      "SonarQube gate: passed".
>   4. ⚠️ Needs you: triage decision needs-human, grouped: leaked secrets (gitleaks: rule + file:line
>      only, "the key is BURNED, rotate it"), malicious packages (MAL- ids, "remove it, do not bump"),
>      major-version upgrades (one line per package with its vulnerability count), other. Show at most
>      10 lines per group plus "+N more"; the HTML version puts the full lists in <details>.
>   5. ❌ Failed: gave-up / failed / retry-later / tests-failed / gate-failed with the honest reason
>      (first line of lastFixError, or the Sonar rules from lastGateIssues).
>   6. Stats line: patrol duration, findings, fixed, for you, failed, skipped.
> - Never print a secret value: show only rule, file, line for gitleaks; never copy unknown fields.
> - Patrol-log phrasing: an Omega agent like src/agents/triage.js. Model = `createLiveModel(OMEGA_LIVE_MODEL)`
>   when set, else a `functionModel` that returns the template lines unchanged. Validate the model's
>   output (same number of lines, each still contains its PR URL / file path); otherwise use the
>   template and log `clerk-fallback`.
> - Files: `reports/<YYYY-MM-DD>.md` and `.html` (date in IST), resolved from the Lantern repo root
>   (`new URL('../../reports/', import.meta.url)`), like the worktrees. HTML: one self-contained file,
>   inline CSS, dark theme, every text value HTML-escaped.
> - GitHub issue on `REPORT_REPO` (label `morning-report` already exists there): find
>   `gh issue list --repo $REPORT_REPO --label morning-report --state all --search "<shiftId> in:title"
>   --json number,title`; if one has the shift id in its title, `gh issue edit <n> --repo ... --body-file`,
>   else `gh issue create --repo ... --title "🏮 Lantern shift report <shiftId>" --label morning-report
>   --body-file`. Always pass `--repo`. Discord: only when DISCORD_WEBHOOK_URL is set, POST
>   `{content}` cut to 1900 characters.
> - API: `writeMorningReport({ shiftId, startedAt, endedAt, publish = true, exec, fetch, model, now,
>   reportsDir })` returns `{ markdownPath, htmlPath, issueUrl }`; plus a CLI at the bottom of
>   src/agents/clerk.js: `node src/agents/clerk.js --shift <id> [--since <iso>] [--no-publish]`.
> - Tests (test/clerk.test.js): a fixture ledger with one of each kind; the ❌ section is present
>   with and without failures; HTML escapes `<script>`; a gitleaks entry with a `secret` field never
>   shows it; a second publish edits the same issue (fake exec); Discord skipped when unset; bad model
>   output falls back to the template. Run npm test at the end.

## [x] T7b: fix six problems from a dry run of the morning report (record this)

> Read AGENTS.md first. A dry run of the Night Clerk on today's real NodeGoat ledger (398 findings,
> 1 PR) showed six problems. Fix them with small changes and extend test/clerk.test.js:
> (1) Major-version upgrades are listed once per vulnerability ("brace-expansion — 1 vulnerabilities"
> six times). Group by package name: one line per package with the total count, sorted by count,
> and correct plurals ("1 vulnerability", "6 vulnerabilities").
> (2) Honesty gap: 178 findings were triaged auto-fix but only 1 was attempted; the other 177 appear
> in no section and the stats say "0 skipped". Add a "⏳ Still queued" count (auto-fix with no fix
> result yet) to the summary line and the stats line, e.g. "177 queued for the next shift".
> (3) With no run log, the patrol log says "No patrol events recorded" although the ledger has fix
> and gate results with times. Fall back to one patrol line per ledger fix/gate result
> (steps.fix / steps.gate completedAt, in IST), as the T7 notes asked.
> (4) `phraseLines` returns `[]` when there are no lines, but the caller reads `.lines` and
> `.fallback`; return `{ lines: [], fallback: false }`.
> (5) A test wrote `runs/s3.jsonl` into the repo: the clerk-fallback log must go through an
> injectable `log` option (default createRunLog(shiftId)), and tests pass a fake.
> (6) Paths print as `reports//2026-12-20.md`; build them with path.join.
> Run npm test at the end.

## [x] T7c: one morning-report issue per shift, even when GitHub search lags

> Read AGENTS.md first. Live test: publishing the same shift report twice, 4 seconds apart, created
> two issues (#1 and #2), because `gh issue list --search` uses GitHub's search index, which lags.
> In src/report/index.js publishIssue: (a) first look for a saved issue number in
> `state/reports/<shiftId>.json` (resolve from the Lantern repo root; write it atomically after a
> create); (b) otherwise list without the search index:
> `gh issue list --repo <repo> --label morning-report --state all --limit 200 --json number,title`
> and match the shift id in the title. Keep `--repo` on every call. Add a test where the second
> publish must edit, not create, even when the fake `gh issue list` returns nothing the second time.
> Run npm test at the end.
> Follow-up from the live check: when several issues match, prefer an OPEN one (then the lowest
> number), ask for `state` in the --json fields, and save the chosen number to
> `state/reports/<shiftId>.json` after an edit too, not only after a create. Test it.

## [x] T7d: SonarQube gate red on Lantern: fix the 2 new issues (record this)

> Read AGENTS.md first. The SonarQube Cloud quality gate on Lantern turned red after T7 (2 new issues).
> Fix exactly these, with the smallest change and no behaviour change, then run npm test:
> - src/report/format.js:18  javascript:S930  This function expects 1 argument, but 2 were provided.
> - src/report/index.js:95  javascript:S8786  Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
> For the regex: replace the path pattern with a non-backtracking approach (e.g. split the line
> on whitespace and take the first token that is a URL or contains '/'), keeping the current tests green.

## [x] T8: the shift loop (6-hour run)

> Read AGENTS.md and docs/DESIGN.md first. Plan, then build.
> Create `src/shift.js` with args `--hours <n>` (default 7), `--target <owner/repo>` (default
> `TARGET_REPO`), `--once`. It clones or updates the target in `state/targets/` and runs `gh repo set-default $TARGET_REPO`
> there (targets are forks; PRs must never go upstream), then loops: Scout →
> Triage → for each auto-fix finding `runOrResume` (sequentially, capped by
> `MAX_TIRION_RUNS_PER_SHIFT`) → sleep until the next 30-minute patrol, with a heartbeat log line
> every 5 minutes. On SIGINT/SIGTERM it finishes writing state and exits. The Night Clerk runs at
> the end, or at `REPORT_AT` (default 06:00 IST). Restarting with the same `--shift-id` resumes the
> shift.
>
> Notes (checked on this machine, 2026-12-20; the owner approved a cap of 10 Tirion runs per shift):
> - At startup `process.chdir()` to the Lantern repo root (`fileURLToPath(new URL('..', import.meta.url))`),
>   so the ledger (`state/`), run logs (`runs/`) and scanner scripts (`scripts/`) resolve the same
>   way whoever starts the shift. Set the config default of MAX_TIRION_RUNS_PER_SHIFT to 10
>   (`.env` and `.env.example` already say 10). Add `--max-runs <n>`, `--shift-id <id>` (default:
>   the IST date the shift starts, YYYY-MM-DD) and `--no-publish` flags.
> - Tests leak into the real ledger: test/restart.test.js wrote `restart-1234567890` etc. into
>   `state/ledger.json`. Make src/ledger.js read its folder from `process.env.LANTERN_STATE_DIR`
>   (default `state`), and make every test that touches the ledger set it to a temp folder.
> - Target clone: `state/targets/<repo name>`. First time: `gh repo clone $TARGET_REPO <dir>`, then
>   `gh repo set-default $TARGET_REPO` inside it. Later: `git -C <dir> fetch origin --prune`, then
>   `git -C <dir> checkout $TARGET_BRANCH` and `git -C <dir> merge --ff-only origin/$TARGET_BRANCH`.
>   Scout gets `{ projectKey: SONAR_TARGET_PROJECT_KEY, directory: <dir>, log }`; runOrResume gets
>   `{ repoDir: <dir>, baseBranch: TARGET_BRANCH, log }`.
> - Fixer: when `origin/lantern/<fp8>` exists but no local branch, create the worktree branch from
>   `origin/lantern/<fp8>` (not from the base), so an earlier pushed fix is continued, never
>   overwritten (a non-fast-forward push would fail). Add a test.
> - Queue per patrol: triage decision auto-fix and no finished 'gate' step. Order: Sonar findings
>   first (BLOCKER, CRITICAL, MAJOR, then the rest), then osv. For osv take at most ONE finding per
>   package per patrol (the one with the highest severity), because one dependency bump fixes all
>   of that package's advisories; the others stay queued. Stop when the shift's Tirion runs reach
>   the cap. A Tirion run = a runOrResume call whose fix step was not already done.
> - Shift state `state/shifts/<shiftId>.json` (atomic): `{shiftId, startedAt, endsAt, tirionRuns,
>   patrols, reportWritten}`. Restarting with the same id keeps startedAt, endsAt and tirionRuns.
>   endsAt = the earlier of startedAt + hours and the next REPORT_AT (IST). At endsAt (or after
>   `--once`) run the Night Clerk (writeMorningReport with shiftId, startedAt, endedAt, publish
>   unless --no-publish), set reportWritten, exit 0.
> - Log lines (run log + console) that the kill -9 demo relies on: `shift-start` / `shift-resume`
>   (with tirionRuns so far), `patrol` (findings, queue size), `skip fp=<fp> (done)` when a finding's
>   checkpoint/ledger says it is finished, `resume fp=<fp> at step=<node>` when a checkpoint exists
>   (add a small `inspectCheckpoint(fp)` helper to src/workflow.js returning the phase and the next
>   node), `run fp=<fp>` for a fresh start, and `heartbeat` every HEARTBEAT_MINUTES with counts —
>   also while a long Tirion run or gate wait is in progress (use setInterval, unref it).
> - SIGINT/SIGTERM: stop starting new work, wait for the current atomic write (no new runOrResume),
>   log `shift-stop`, exit 0; checkpoints let the next start resume. Never swallow errors silently:
>   a failed finding is logged (`finding-error`) and the loop continues.
> - test/shift.test.js with injected scout, triage, runOrResume, clerk, clock and sleep (export a
>   `runShift(options)` function; the CLI calls it): cap respected; Sonar before osv; one osv per
>   package; heartbeat logged; second start with the same id resumes tirionRuns; --once writes the
>   report once. Run npm test at the end.

## [x] T8b: keep patrolling after the cap; no gate on empty branches

> Read AGENTS.md first. Review of T8 found three problems for the 6-hour unattended run. Fix them
> with small changes and extend test/shift.test.js / test/restart.test.js:
> (1) When tirionRuns reaches the cap, src/shift.js leaves the loop, writes the report and exits,
> possibly hours before endsAt; the night run must keep patrolling (scan, triage, heartbeats) until
> endsAt. After the cap, still call runOrResume for findings whose 'fix' step is already done but
> whose 'gate' is not (gate retries cost no Tirion run), and skip the rest with a `cap-reached`
> log line once per patrol. Only `--once`, a stop signal, or endsAt end the shift.
> (2) In src/workflow.js, when the fix result status is `no-change` or `gave-up` (or the fix step
> is done with one of those), do not run the gate on an empty branch: the gate and record steps
> record status `no-change` / `gave-up` and the workflow finishes. In src/shift.js, skip findings
> whose fix step is done with `no-change` or `gave-up` (log `skip fp=... (no-change|gave-up)`).
> (3) src/shift.js line `queue = queue.filter((f) => !f.steps?.gate?.done)` is dead code (Scout
> findings carry no steps); remove it.
> Run npm test at the end.

## [x] T8c: covered findings (no duplicate PRs) and shift state saved at start

> Read AGENTS.md first. The recorded kill -9 demo on NodeGoat showed two problems. Fix them with
> small changes and tests (temp LANTERN_STATE_DIR, fakes, no network):
> (1) Duplicate PRs: Sonar reports one finding per line (contributions.js:32, :33, :34 eval()),
> each Fixer run replaced all three lines, so three PRs (#2, #3, #4) made the same change. After the
> gate returns `opened`, compute the lines the branch changed in base numbering
> (`git -C <worktree> diff -U0 <base>...HEAD`, parse `@@ -a,b +c,d @@` hunks; b=0 means an insertion
> at a) and mark every OTHER ledger finding with the same file, a line inside a changed range, and
> no finished gate step as covered: gate step done with `{status: 'covered', coveredBy: <fp>,
> url: <pr url>}` and finding `status: 'covered'`, `prUrl`. Log `covered fp=<fp> by=<fp>`. The
> shift queue skips covered findings (`skip fp=... (covered)`). The Night Clerk lists covered
> findings under their PR line ("also covers 2 findings: ...") and counts them in the stats.
> (2) src/shift.js saves the shift state only after the first finding, so a kill during the first
> Tirion run lost it and the restart logged `shift-start` with a new startedAt. Save the state
> right after creating it, and log `shift-resume` whenever a state file already existed.
> Run npm test at the end.

## [x] T10: short, honest morning report: handover, What went wrong, dashboard, Discord + voice note

> Read AGENTS.md first. Task T10: make the Night Clerk's morning report short, honest and easy to
> read, add a Discord message with a voice note, and make the HTML page a one-page dashboard.
> Keep the existing sections and behaviour (issue reuse, ledger reading, patrol-log phrasing through
> Omega). Change src/report/*.js, src/agents/clerk.js, src/config.js and tests only.
> 
> Checked on this machine (use exactly):
> - Node 24: global fetch, FormData and Blob exist.
> - edge-tts is a CLI on PATH: `edge-tts --voice en-US-AndrewNeural --text "<script>" --write-media <file.mp3>`
>   (exit 0 and a non-empty mp3 on success). It needs the network; it may be missing or fail.
> - Discord webhook with a file: POST multipart/form-data to DISCORD_WEBHOOK_URL with field
>   `payload_json` = JSON.stringify({ content }) and field `files[0]` = new Blob([mp3Bytes], { type: 'audio/mpeg' })
>   with filename `lantern-<date>.mp3`. Without a file, keep the JSON post. Discord `content` max 2000 chars.
> - Shift state: state/shifts/<shiftId>.json has { startedAt, endsAt, tirionRuns, patrols } (LANTERN_STATE_DIR
>   overrides "state"). Run log: runs/<shiftId>.jsonl, one JSON event per line; events used below:
>   shift-start, shift-resume, shift-stop, patrol, run, resume, fix, gate, covered, cap-reached,
>   finding-error, scanner-error, heartbeat, clerk-fallback. A shift-resume after an earlier event
>   means Lantern was stopped and restarted; the next `resume` line says which step it picked up at.
> 
> 1. Handover at the top (Markdown, HTML, Discord and voice all start from the same facts), at most
>    5 short lines, in the Night Clerk's voice, for example:
>    "🏮 Good morning. 7h on patrol, 398 findings checked, 10 Tirion runs.
>     ✅ 4 fixes ready for review, each passed the SonarQube gate (PR #1, #2, …).
>     ⚠️ Most urgent: 1 leaked secret (rotate it), 1 malicious package.
>     ❌ What went wrong: I was stopped once and resumed; 1 fix failed the gate twice and I gave up.
>     👉 214 more items need a human; the full list is below."
>    Never pick the words with a model; build them from counts. Leave a line out when it has nothing to say.
> 2. New section "🩹 What went wrong" right after the handover, always present, built from the run log
>    and ledger: each restart ("stopped at 13:38 IST, resumed at 13:38, picked up <title> at step fix"),
>    finding-error and scanner-error lines, fixes that failed or were retried later (with the first line
>    of the reason), gate-failed rounds sent back to Tirion, gave-up findings, cap-reached ("hit the cap of
>    N Tirion runs at 03:10; X findings wait for the next shift"), covered findings ("PR #2 also fixes N
>    findings on the same lines"), and one fixed honesty line about what Lantern did not check:
>    "Fixes were syntax-checked (node --check) and checked by SonarQube; the target's own test suite was
>    not run" — only when TARGET_TEST_COMMAND is empty, otherwise say which command ran. If nothing went
>    wrong apart from that, say "Nothing else went wrong tonight."
> 3. Shorter body: Patrol log goes to the end, inside <details> in Markdown and HTML (GitHub renders
>    <details>). "Needs you" shows at most 5 lines per group in Markdown with "+N more (full list in
>    reports/<date>.html)"; HTML keeps the full list but collapsed after 5. Rename "Show all N findings"
>    to "Show N more". In HTML, URLs in any line become clickable links (escape everything else).
> 4. HTML dashboard: below the title, a row of number tiles: Fixed, Needs you, Failed, Tirion runs,
>    Hours on patrol; then the handover, the voice note as <audio controls src="<date>.mp3"> when the mp3
>    exists, What went wrong, Fixed, Needs you, Failed, Patrol log. Same dark theme, readable on a phone.
> 5. Voice note: a 20-45 second spoken script (no emoji, no URLs, no file paths, no secret values; spell
>    "PR" as "pull request") built from the handover facts, ending with "That's the handover. Lantern,
>    signing off." Write reports/<date>.mp3 by running edge-tts through the injectable `exec` with
>    voice from config REPORT_VOICE (default en-US-AndrewNeural); VOICE_NOTE=off disables it. If edge-tts
>    is missing or fails, log event `voice-note-skipped` with the reason and carry on; the report must
>    never fail because of the voice note. Return voicePath (or null).
> 6. Discord: post only the handover + up to 5 "What went wrong" lines + the issue URL, under 2000 chars,
>    with the mp3 attached when present. If Discord fails, log `discord-failed` with the HTTP status and
>    still return normally (the issue is the main copy).
> 7. clerk.js CLI: add `--no-voice`. Print the paths it wrote and the issue URL.
> Tests (fakes only, no network, temp dirs): handover lines for a night with and without problems; a
> restart in the run log shows in What went wrong; Discord multipart body has payload_json and files[0]
> when an mp3 exists and JSON otherwise, content <= 2000; edge-tts failure gives voice-note-skipped and
> the report still writes; HTML links are clickable and other text stays escaped. Run npm test at the end.

## [x] T10b: report review fixes (real newlines, restarts, cap, covered, voice)

> Read AGENTS.md first. Review of T10 (dry run on the real demo-kill shift) found these bugs. Fix them
> with small changes and make the tests catch each one:
> (1) Literal backslash-n: src/report/format.js joins with '\\n' (two characters) in `header`,
> renderMarkdown and formatNeeds, and src/report/index.js does the same for the Discord content, so the
> Markdown issue and Discord show "\n". Use real newlines. Test: rendered Markdown and Discord content
> contain no backslash followed by n.
> (2) Restarts missing. The run log of a restart looks like: shift-start, patrol, run fp=A, then (process
> killed) shift-start or shift-resume, patrol, skip, resume fp=A with data.message "resume fp=<fp> at
> step=fix". Treat every shift-start/shift-resume after the first as a restart. "Stopped at" is the
> timestamp of the last event before it (the time Lantern went quiet), "resumed at" its own timestamp;
> the picked-up finding is the next `resume` event: title from the ledger entry with that fingerprint,
> step from `at step=(\w+)` in data.message. Line: "Lantern was stopped at 13:38 IST and restarted at
> 13:38; it picked up <title> at step fix without redoing finished work."
> (3) cap-reached data is { tirionRuns, maxRuns }: say "Hit the cap of <maxRuns> Tirion runs at <time>;
> <N> auto-fix findings wait for the next shift" where N = the report's queued count. Once per shift.
> (4) covered events carry no number/count: build the line from the ledger instead, once per covering
> PR: group entries with status 'covered' by steps.gate.result.coveredBy and url; "PR #2 also fixes 5
> findings on the same lines (one Sonar finding per line)". PR number from the url.
> (5) Tirion runs: use tirionRuns from state/shifts/<shiftId>.json (LANTERN_STATE_DIR) when it exists,
> else count `run` events plus `resume` events at step fix.
> (6) Handover: add the "⚠️ Most urgent" line when there are leaked secrets or malicious packages
> ("1 leaked secret (rotate it), 1 malicious package (remove it)"); the "❌" line summarises What went
> wrong in words (restarts, failed/gave-up fixes, cap) and is left out when only the honesty line is
> there; drop "0 failed items". Remove the odd `summary` pluralisation (`need${...?'':''}`).
> (7) "+N more (full list in reports/<date>.html)": put the real date in, not "<date>".
> (8) Voice script: only facts from the handover; drop the fixed filler sentences ("Thank you for
> keeping…", "rotate any exposed credentials" unless there is a leaked secret); turn "PR #1, #2" into
> "pull requests 1 and 2" with no '#' left; keep the sign-off line.
> (9) test/clerk.test.js: the fake exec writes 'mp3 bytes' to args.at(-1) for every command, so the
> `gh issue list` call created a file named "number,title,state" in the repo. Only write for the
> edge-tts command, and only inside the temp dir.
> Run npm test at the end.

## [x] T10c: report crash with more than 5 needs-you items

> Read AGENTS.md first. Bug from T10b: src/report/format.js formatNeeds() uses `endedAt`, which is not in
> its scope, so any report with more than 5 items in a "Needs you" group throws
> "ReferenceError: endedAt is not defined" (the real NodeGoat report has 220). Fix: writeMorningReport
> already computes `date` (IST, YYYY-MM-DD) for the file names; pass it to buildSections as `reportDate`
> and on to formatNeeds, so the "+N more (full list in reports/<date>.html)" line names the same file
> that was written. Add a test with 7 needs-human entries in one group that checks the "+2 more" line and
> the date. Run npm test at the end.

## [x] T10d: SonarQube S5868 and a flaky restart test

> Read AGENTS.md first. Two small fixes after T10:
> (1) SonarQube rule javascript:S5868 (MAJOR, turns the quality gate red): src/report/index.js line 153,
> "Move this Unicode combined character '⚠️' outside of the character class". The voice script strips
> emoji with a character class /[🏮✅⚠️❌👉🩹]/gu; '⚠️' is two code points. Replace it with an
> alternation, e.g. /(?:🏮|✅|⚠️|❌|👉|🩹)/gu (or a list of strings), same behaviour.
> (2) Flaky CI test: test/restart.test.js waits at most 200 x 10 ms = 2 s for the child process to write
> `calls`; on a slow GitHub runner loading Omega takes longer and the test fails with ENOENT (it failed
> on two CI runs). In both restart tests wait up to 20 s (poll every 25 ms) and give a clear assertion
> message if it never appears. Run npm test at the end.

## [x] T10e: "rotate them" when there are several secrets

> Read AGENTS.md first. Wording fix in the morning report handover: the "⚠️ Most urgent" line says
> "5 leaked secrets (rotate it)". Make the pronoun follow the count: "1 leaked secret (rotate it)",
> "5 leaked secrets (rotate them)"; likewise "1 malicious package (remove it)" / "2 malicious packages
> (remove them)". The per-item lines under "Leaked secrets" ("the key is BURNED, rotate it") are about
> one key each and stay as they are. Add a test for the singular and plural lines. Run npm test at the end.

## [x] T9a: the patrol runs as an Omega workflow

> Read AGENTS.md first. Task T9a: run the patrol itself on Omega, so every step of the night is an Omega
> agent or workflow. Today src/shift.js calls scout() and triage() directly; the per-finding fix → gate →
> record path already runs as an Omega workflow in src/workflow.js (AgentWorkflowRunner, defineTool,
> rt.tools.register, nodes [{id,kind:'input'|'tool'|'output',config:{tool}}], edges [{id,source,target}];
> a tool node's input is the previous tool-result envelope, so close over values instead of reading input).
> 1. New src/patrol.js exporting `runPatrol({ directory, projectKey, log, scout, triage })`: builds an Omega
>    workflow `lantern-patrol` (input → scout → triage → queue → output) with three tools registered on an
>    OmegaRuntime: `scout` (calls the scout agent, stores findings), `triage` (calls the triage agent, stores
>    decisions), `queue` (the current queue rules moved out of shift.js unchanged: auto-fix only, Sonar first
>    by severity BLOCKER/CRITICAL/MAJOR, at most one osv finding per package). Run it with
>    AgentWorkflowRunner and return { findings, decisions, queue }. No checkpoint file is needed for the
>    patrol (a killed patrol simply runs again; it is read-only).
> 2. src/shift.js uses runPatrol instead of calling scout/triage and building the queue itself; keep the
>    injectable scout/triage options and pass them through. The `patrol` log event gains
>    data.workflow = 'lantern-patrol'.
> 3. Test in test/patrol.test.js with fake scout/triage: the queue order and the one-osv-per-package rule,
>    and that the workflow ran its three tool steps in order. Existing shift tests must still pass.
> Run npm test at the end.

## [x] T9b: a failed patrol never ends the shift

> Read AGENTS.md first. Robustness for the 7-hour unattended run. In src/shift.js an exception thrown by
> a patrol (runPatrol, e.g. a network error) or by the per-patrol target update (git fetch/merge, gh) is
> not caught, so it ends the whole shift. Also src/patrol.js returns undefined findings if the Omega
> workflow run finishes without running every tool step.
> 1. src/patrol.js: after runner.run, if findings, decisions or queue is undefined, throw an Error naming
>    the step that did not run (include the workflow result status if the runner returns one).
> 2. src/shift.js: wrap each patrol (the target update when patrols > 0, runPatrol and its patrol log)
>    in try/catch: on error log event `patrol-error` (level error, data.message = first line) and go on
>    to the normal sleep until the next patrol; never end the shift because of it. Three patrol-errors in
>    a row still keep going but log `patrol-error` with data.streak. The initial clone at shift start may
>    still fail the shift (nothing to work on).
> 3. Tests in test/shift.test.js: a patrol that throws once is logged as patrol-error and the next patrol
>    runs and fixes its queue. Run npm test at the end.

## [x] T9: polish: pull-the-plug demo script, runbook, coverage

> Read AGENTS.md and docs/DESIGN.md first. Task T9: tools for someone trying Lantern for the first time.
> IMPORTANT: a real night shift is running right now from this repo (state/, runs/, the NodeGoat fork).
> Do NOT run `npm run shift`, the new demo script, or anything that pushes, opens PRs or touches state/,
> runs/ or reports/. Only write files and run `npm test` (tests use temp dirs).
> 1. scripts/demo-plug.sh + `npm run demo:plug`: the pull-the-plug test in one command. Takes an optional
>    shift id (default demo-plug-<YYYYmmdd-HHMM>). Starts `node src/shift.js --shift-id <id> --once
>    --max-runs 2 --no-publish` in its own process group (setsid) with output to runs/<id>.out, waits
>    (up to 10 min) until runs/<id>.jsonl has a "run" event, waits 15 s more so Tirion is mid-fix, then
>    `kill -9 -- -<pgid>` (the whole group, Tirion included), prints the checkpoint files in
>    state/checkpoints/, restarts the same command and waits for it to exit, then prints from the jsonl,
>    in order and with IST times, every shift-start/shift-resume, skip, run, resume, fix and gate line,
>    and finally "PASS" if a `resume ... at step=` line came after the kill and no fingerprint that had a
>    finished fix before the kill got a new `run` line, else "FAIL" and exit 1. Bash with `set -euo
>    pipefail`; jq is installed. Header comment says it uses the configured TARGET_REPO and can open a
>    real PR on it.
> 2. docs/RUNBOOK.md (plain, short): what you need; start a night (`npm run shift -- --hours 7`; block
>    sleep with `systemd-inhibit --what=sleep:idle:handle-lid-switch`); what the log lines mean
>    (shift-start/resume, patrol, skip, run, resume, fix, gate, covered, cap-reached, heartbeat,
>    patrol-error, finding-error); stop it cleanly (Ctrl+C / SIGTERM finishes the current step) or hard
>    (kill -9) and restart with the same --shift-id; where things live (state/ledger.json,
>    state/checkpoints, state/shifts, state/worktrees, runs/, reports/); the morning report (issue on
>    REPORT_REPO, Discord with a voice note, reports/<date>.html); every .env setting from .env.example
>    with one line each; troubleshooting (SonarQube gate pending, Tirion exit 75 means retry later,
>    gave-up after 2 rounds, cleaning old worktrees with `git worktree prune`).
> 3. package.json: add "demo:plug": "bash scripts/demo-plug.sh" and "coverage": "node --test
>    --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info
>    test/*.test.js"; add coverage/ to .gitignore. Run `bash -n scripts/demo-plug.sh` and npm test.

## [x] T9c: restart test hang; the missing demo script

> Read AGENTS.md first. Two things. A real night shift is running from this repo: do NOT run
> `npm run shift`, the demo script, or anything that pushes or touches state/, runs/ or reports/.
> (1) Fix a hang first. test/fixtures/restart-child.mjs "blocks" with `await new Promise(() => {})`.
> That keeps nothing alive, so Node exits by itself (unsettled top-level await) right after writing
> `calls`; if that happens before the test's child.kill('SIGKILL'), test/restart.test.js waits forever
> on `child.once('exit')` (it hung in about half of 6 runs tonight, and it hung your own npm test in T9).
> Make the fixture really block (e.g. `await new Promise(() => setInterval(() => {}, 60_000))`), and in
> both restart tests only wait for 'exit' when child.exitCode === null && child.signalCode === null.
> Check: run `for i in 1 2 3 4 5 6; do timeout 60 node --test test/restart.test.js | grep -E '^ℹ (pass|fail)'; done`
> and every run must pass 4.
> (2) T9 left out scripts/demo-plug.sh. Write it as docs/tirion/T9.txt item 1 describes (read it), add
> .gitignore entry `coverage/`, and check `bash -n scripts/demo-plug.sh`. Do not run the script.
> Finish with `timeout 300 npm test`.

## [x] T9d: demo-plug always printed FAIL

> Read AGENTS.md first. Bug in scripts/demo-plug.sh (do NOT run the script; a real shift is running):
> `resumed=$(tail ... | jq -e 'select(.event == "resume" ...)' >/dev/null 2>&1)` captures the command's
> output, which is redirected away, so $resumed is always empty and the script always prints FAIL; and
> under `set -e` a jq exit status of 4 (no match) inside that assignment ends the script with no message.
> Use `if tail ... | jq -e ... >/dev/null 2>&1; then resumed=true; else resumed=false; fi`. Also print the
> reason on FAIL ("no resume line after the kill" / "fingerprint <fp> was run again"). Check with
> `bash -n scripts/demo-plug.sh` and shellcheck if installed, then `timeout 300 npm test`.

## [x] T9e: SonarQube S2259 in the shift loop

> Read AGENTS.md first. SonarQube rule javascript:S2259 turns the quality gate on main red:
> src/shift.js line 89, "TypeError can be thrown as 'queue' might be null or undefined here." (from T9b:
> `let findings; let queue;` are only assigned inside the try). The catch path always `continue`s or
> `break`s, but make it explicit for the analyser: declare `let findings = []; let queue = [];` and keep
> the behaviour the same. A real shift is running: do not run `npm run shift` or anything that touches
> state/, runs/ or reports/. Finish with `timeout 300 npm test`.

## [x] T9f: SonarQube S2259, second try

> Read AGENTS.md first. SonarQube S2259 is still open on src/shift.js line 89 after T9e ("TypeError can be
> thrown as 'queue' might be null or undefined here", `for (const finding of queue)`): the analyser
> follows `({ findings, queue } = await runPatrol(...))` into src/patrol.js, where `let queue;` may be
> returned unset. Make both sides explicit without changing behaviour: in src/patrol.js initialise
> `let findings = []; let decisions = []; let queue = [];` and turn the "did not run" check into tracking
> which tool steps actually ran (a Set of step names filled inside each tool) so a missing step still
> throws; in src/shift.js take `const result = await runPatrol(...)` and use
> `findings = result.findings ?? []; queue = result.queue ?? [];`. A real shift is running: do not run
> `npm run shift` or touch state/, runs/ or reports/. Finish with `timeout 300 npm test`.

## [x] T10f: honest failures and counts in the real night report

> Read AGENTS.md first. The real night report (reports/2026-12-21.md, shift 2026-12-20-night) is wrong in
> three ways. Fix src/report/ so it is honest, add tests, and keep everything else as it is.
> 
> 1. "## ❌ Failed" says "No failures tonight", but three Tirion fixes failed: the run log
>    runs/2026-12-20-night.jsonl has `fix` events with data.status 'failed' for 9f1de707 (ajv, exit 1),
>    391ab2a5 (body-parser, exit 143) and 56208bdf (brace-expansion, exit 1). The shift puts a failed
>    finding back in the queue (ledger keeps fixAttempts and lastFixError), so `isFailed(entry)` misses it.
>    Build the failed list from this shift's `fix`/`gate` events with a failed status (one line per
>    fingerprint, last event wins unless a later event fixed it): title, a short reason from the event
>    (exit 143 → "Tirion ran out of time (timed out)"; otherwise the first line of stderr that is not the
>    "tirion: session" line, or "Tirion exited with code N"), and "will be retried next shift" when the
>    ledger entry is back in the queue. Count them in the handover's "What went wrong" line too
>    ("3 Tirion fixes failed: ajv, body-parser, brace-expansion").
> 2. "✅ 9 fixes ready" counts PRs #1 and #2 from earlier shifts. Split it: fixes made this shift (a
>    `gate` event with a PR in this shift's run log) under "## ✅ Fixed", and earlier PRs that are still
>    waiting under a short line "Still waiting for review from earlier shifts: #1, #2". The handover counts
>    only this shift's fixes.
> 3. "17 findings checked" is not what happened: the `patrol` events say how many findings the patrol saw
>    and queued (data.findings, data.queue). Say "<last patrol findings> findings on patrol (<queue>
>    auto-fixable)" in the handover and in the stats line.
> 
> Add tests in test/ using a small fixture shaped like the real log. A real shift is not running now, but
> do not run `npm run shift` and do not publish anything (no --publish, no network). You may regenerate
> the local report with `node src/agents/clerk.js --shift 2026-12-20-night --no-publish --no-voice` to
> check the output. Finish with `timeout 300 npm test`.

## [x] T10g: Omega time limit for Tirion, real failure reasons

> Read AGENTS.md first. Two follow-ups from the real night shift 2026-12-20-night.
> 
> 1. Real bug: the body-parser fix (391ab2a5) was killed after exactly 2m 00s (exit 143). Omega's
>    CommandSubagentRunner stops a subagent after DEFAULT_SUBAGENT_TIMEOUT_MS = 120_000 unless it gets
>    a timeoutMs (node_modules/@future-agi/omega-core/dist/subagents.js: input.timeoutMs ??
>    profile.timeoutMs ?? defaultTimeoutMs). src/agents/fixer.js passes `--timeout 900` to Tirion but no
>    timeoutMs to Omega, and config.TIRION_TIMEOUT_SECONDS (900) is not used there. Use
>    config.TIRION_TIMEOUT_SECONDS for both: Tirion's --timeout, and timeoutMs (seconds * 1000 plus a
>    30 s grace) on the CommandSubagentRunner run. Add a test that the run gets that timeoutMs.
> 2. src/report/format.js failure reasons now show a tool trace ("tool: grep, ..."). Read the reason from
>    the stderr instead, in this order: a line "permission: shell, <cmd>, denied ..." → "Tirion's headless
>    permission mode blocked `<cmd>`"; a line "tirion: cancelled after <time>" → "Tirion was stopped after
>    <time> (time limit)"; exit 143 → "Tirion was stopped (time limit)"; else the first "error:" line; else
>    "Tirion exited with code N". Also "1 Tirion fix failed" in the singular. Add tests from the real
>    stderr shapes (copy short lines from runs/2026-12-20-night.jsonl fix events).
> 
> Do not run `npm run shift` and do not publish anything. Finish with `timeout 300 npm test`.

## [x] T10h: older items that still need a human

> Read AGENTS.md first. The real night report (shift 2026-12-20-night) says "Nothing needs a human
> tonight", but the ledger (state/ledger.json) still holds about 220 findings triaged as needs-human by
> earlier shifts that nobody has dealt with. The report only looks at entries this shift touched, so it
> hides them. Fix src/report/ so it stays honest without flooding the report:
> 
> - Pass the still-open needs-human entries that are outside this shift to buildSections as a separate
>   list (not covered, not fixed).
> - Handover: when this shift found none but older ones exist, add one line
>   "👉 Nothing new needs you tonight; <N> older items from earlier shifts still do."
>   (keep the handover at 5 lines or fewer; drop the "Still waiting for review" line into the Fixed
>   section if you need the room). Most urgent (leaked secrets, malicious packages) counts these too.
> - "## ⚠️ Needs you" in Markdown: say the same, then the same grouped summary as for this shift's items
>   (counts per group, at most 5 lines per group, "+N more (full list in reports/<date>.html)").
> - HTML: show the older items under their groups, collapsed in <details>.
> - Stats line: "<n> for you (<N> older)".
> Add tests. Do not run `npm run shift` and do not publish anything (no network). Finish with
> `timeout 300 npm test`.

## [x] T11: retry failed fixes instead of resuming them past the fix step

> Read AGENTS.md first. Bug found by `npm run demo:plug` (log runs/demo-plug-20261221-0952.jsonl): the
> findings whose fix failed last night (9f1de707 ajv, 391ab2a5 body-parser, 56208bdf brace-expansion)
> have checkpoints in state/checkpoints/ with phase "failed" and nextNode "gate". A new shift logs
> `resume fp=… at step=gate`, runOrResume finishes in ~4 s without running Tirion, no fix/gate event is
> logged, and src/shift.js still does state.tirionRuns++ for it. So failed fixes are never retried, and
> they use up the run cap (the demo shift hit its cap of 2 in 7 seconds and stopped).
> 
> Fix src/shift.js and src/workflow.js:
> 1. If a finding's checkpoint ended with a failed fix (checkpoint phase "failed", or the ledger's fix
>    step result has status failed / retry-later / gate-failed), it is a retry, not a resume: move the old
>    checkpoint aside to state/checkpoints/failed/<fp>-<timestamp>.json, then start the workflow fresh and
>    log `run` with data { retry: <fixAttempts + 1> }. A finding with 2 or more fix attempts stays
>    gave-up and is skipped, as now.
> 2. Count state.tirionRuns only when the fix step actually runs Tirion in this pass (a fresh run, a
>    retry, or a resume whose next step is fix), not for a resume past the fix step.
> 3. scripts/demo-plug.sh waits for a `run` event; also accept `resume … at step=fix`.
> Add tests for: a failed checkpoint is retried (Tirion called again, `run` with retry logged), a resume
> past the fix step does not count toward the cap, and gave-up is still skipped.
> Do not run `npm run shift` or `npm run demo:plug` and do not touch the real state/ (use temp dirs in
> tests). Finish with `timeout 300 npm test`.

## [x] T12 to T15: after the first night

The full briefs are in `docs/tirion/`.

- [x] T12: a real gate for dependency fixes (`npm ci`, integrity hashes, advisory rescan). T12b fixes the SonarQube issue it caused.
- [x] T13: pace fixes across the night, log and retry gate errors, requeue, reports by shift id.
- [x] T14: offline pull-the-plug demo.
- [x] T15: count the fixes still waiting, and name advisories an upgrade brings in.

## Backlog from review
- [ ] A full disk makes `npm ci` fail in the dependency gate, which then counts against the fix. Treat ENOSPC as a machine problem and retry later.
- [x] T13: log the failing workflow step, retry transient SonarQube polling errors, and resume a failed gate without rerunning a completed fix.
- [x] T13: name report files by shift ID so shifts on the same day do not overwrite one another.

- src/shift.js patrol-error: the first-line split uses /\\r?\\n/ (escaped), so a multi-line error is logged whole.


- (T7d review) `urlOrPath` now keeps trailing punctuation ("research.js."), so a live model that
  drops the full stop would trip the fallback; strip trailing `.,;:)` from the token.

- (T7 still) HTML report: make PR and file links clickable; the <details> label says "Show all 39
  findings" for the package list, say "packages".

- (T3 review) `classifyFinding` applies the secret and auth/crypto regexes to osv titles, so
  `es5-ext` ("...toStringTokens") is called a leaked secret. Apply the secret rule only to gitleaks
  and Sonar secret rules, and the auth/crypto rule only to Sonar findings.
- (T3 review) 167 osv auto-fix findings come from far fewer packages: the Fixer (T4/T6) should
  group dependency bumps into one fix per package@version, and handle transitive packages (npm
  `overrides`) differently from direct ones.
- (T2/T3 review) Scanners resolve `scripts/*.sh` relative to the current folder; resolve them from
  the repo root (`new URL('../../scripts/', import.meta.url)`) so the shift can run from anywhere.
