# Night Shift hackathon: rules, checklist, timeline

Source: https://www.wemakedevs.org/hackathons/nightshift (read 2026-12-19).
Sponsors: Sonar (Tirion, SonarQube) and Future AGI (Omega).

## Deadlines (IST)

- Hacking: Thu Dec 17 00:01 → **submissions close Wed Dec 23 23:59 IST**
- Our 6-hour unattended run: **night of Dec 21** (backup run: night of Dec 22)

## Qualify checklist (all required)

- [ ] Public GitHub repo, started during the hackathon, with a README (what the agents do, how to run them)
- [ ] Built with **Tirion** as the main tool (other tools listed in README)
- [ ] SonarQube Cloud project linked; **quality gate passing on `main`**
- [ ] Agents run on **Omega**; ≥ **6 hours unattended**, log in `runs/` with timestamps
- [ ] **Pull-the-plug test**: kill mid-job, restart, carries on without redoing finished work
- [ ] Demo video ≤ **3 minutes**: Tirion building, agents working, the pull-the-plug test
- [ ] Feedback form on Tirion and Omega
- [ ] Every team member registered on WeMakeDevs
- [ ] (Draw) Star github.com/future-agi/omega
- [ ] (Bonus) X + LinkedIn posts tagging @SonarSource @FutureAGI_ @WeMakeDevs, links in submission

Answering an agent's question during the 6 hours counts as touching it. Lantern must never ask.

## Scorecard (100)

- 25 Tirion + SonarQube use (Sonar): Tirion central, Sonar issues visibly found and fixed, gate green on real code
- 25 Omega use (Future AGI): clear roles and handoffs, no repeated work after restart, long readable log
- 20 Work together: Good = both tools; Better = agents act on Sonar results; **Best = every change through Tirion, nothing merged until Sonar passes** ← our target
- 20 Would a real team run it? (WeMakeDevs)
- 10 Demo video
- Tie-break: the "work together" score

## Demo video script (≤ 3:00)

1. 0:00–0:20 Hook: "Your security engineer works nights now." Show the morning report.
2. 0:20–0:50 Tirion building Lantern (screen recording of a Tirion session + SonarQube fix).
3. 0:50–1:40 The crew working: Scout → Triage → Tirion fixing → Sonar gate → PR.
4. 1:40–2:20 Pull the plug: `kill -9`, restart, log shows skip/resume.
5. 2:20–2:50 6h run log + SonarQube gate green + PR list.
6. 2:50–3:00 Close on the morning report.

## Timeline

| Day | Goal |
|---|---|
| Sat Dec 19 | Setup: repo, dev env, SonarQube, targets, Tirion + Omega installed with a model |
| Sun Dec 20 | Tirion builds T1–T4 (ledger, scanners, triage, one finding end to end) |
| Mon Dec 21 | T5–T8 (gatekeeper, report, shift loop, restart). **Start the 6h+ run at night** |
| Tue Dec 22 | Fix what the run exposed; polish the report; backup overnight run |
| Wed Dec 23 | Video, README, feedback form, social posts. **Submit before 23:59 IST** (aim for 18:00) |
