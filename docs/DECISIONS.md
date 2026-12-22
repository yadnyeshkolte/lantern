# Decisions

Short records of choices that aren't obvious from the code. Newest first.

## 2026-12-23: measure waiting work and separate advisory changes

The final patrol queue measurement supersedes earlier ones, even when it is zero; reports omit
unmeasured waiting counts. OSV advisory deltas ignore version changes and match aliases within
package/advisory pairs. Introduced advisories are for human review; new malicious dependencies
still block using the existing version-specific comparison.

## 2026-12-22: distinguish gate outages from rejected fixes

A failed workflow checkpoint resumes at the first unfinished node. A completed fix is not rerun
or charged to a Tirion cap unless the gate actually rejected the change and reopened the fix.
Shift and requeue commands share PID locks scoped to the state directory, so a killed shift's
checkpoint can be resumed without manually unlocking it. Requeue resets ledger state, not Git history.

## 2026-12-22: separate npm cache priming from dependency verification

Tirion regenerates the lockfile offline. Lantern primes the cache in a disposable copy, never
copies the primed manifests back, and verifies the committed files in separate scratch directories.
The baseline OSV scan distinguishes new malware findings from existing ones; neither an unavailable
scanner nor a green Sonar gate alone can approve a dependency change.

## 2026-12-22: the offline demo kills inside the fake fix
The child signals readiness over IPC after appending the fake fix call but before marking
it complete. The parent kills it then, not after a sleep or a `run` log line. The interrupted
fix should therefore appear twice in the side-effect file; completed work should appear once.

## 2026-12-19: every gh call names the target repo explicitly
Targets are forks. In a fork's clone, `gh pr create` can resolve to the upstream parent
(OWASP/NodeGoat), and an unattended night could then open PRs on someone else's project. So every
gh call passes `--repo $TARGET_REPO` (and `--base $TARGET_BRANCH` for PRs), and the clone runs
`gh repo set-default $TARGET_REPO`.

## 2026-12-19: ClamAV is optional, not core
ClamAV matches virus signatures in files. On a source repo it almost never fires, and it gives
Tirion nothing to fix, which earns no "work together" points. Supply-chain malware is covered by
osv-scanner's `MAL-` advisories (found MAL-2023-462 in NodeGoat). ClamAV may be added later
for build artifacts or uploads.

## 2026-12-19: scanners run in Docker
osv-scanner and gitleaks run from their official images (`ghcr.io/google/osv-scanner`,
`ghcr.io/gitleaks/gitleaks`), so nothing is installed on the host and the versions match CI.
gitleaks always runs with `--redact`, and secret values never enter logs or reports.

## 2026-12-19: every LLM step has a deterministic fallback
Triage and the Night Clerk use `OMEGA_LIVE_MODEL` when it's set, and otherwise a scripted model
that applies the rule table and template. A missing or failing key must not end a 6-hour run.

## 2026-12-19: Tirion writes product code
Hackathon rule: Tirion must be the main build tool. Other agents set up, review, and drive
Tirion headlessly; feature work is queued in `docs/TIRION_TASKS.md`.

## 2026-12-19: NodeGoat fork as the main target
A deliberately vulnerable Node app has enough findings for a 6-hour run and a strong demo.
json-pretty is the "real project" target. PRs go only to these owned repos.
