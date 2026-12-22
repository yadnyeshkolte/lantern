import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { list, markStep, upsertFinding } from './ledger.js';
import { fixedVersions, selectTarget } from './dependency-target.js';
import { rankFinding } from './finding-rank.js';
import { lockName, packageNameAt } from './agents/npm-files.js';
import { isMalicious } from './scanners/osv.js';

function lockCopies(lock) {
  if (lock.packages) return Object.entries(lock.packages).filter(([path]) => /(?:^|\/)node_modules\//.test(path));
  const copies = [];
  function walk(dependencies, prefix = '') {
    for (const [name, entry] of Object.entries(dependencies ?? {})) {
      const path = `${prefix}node_modules/${name}`;
      copies.push([path, entry]);
      walk(entry.dependencies, `${path}/`);
    }
  }
  walk(lock.dependencies);
  return copies;
}

async function readCopies(directory) {
  try { return lockCopies(JSON.parse(await readFile(join(directory, lockName), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function blockedReason(group, bundled) {
  if (group.some(isMalicious)) return 'malicious: remove it, do not bump it';
  const copy = bundled.find(([path, entry]) => (entry.name ?? packageNameAt(path)) === group[0].package);
  const parent = copy?.[0].split('/node_modules/').slice(0, -1).at(-1);
  return parent ? `bundled inside ${packageNameAt(parent)}; upgrade the parent` : null;
}

function hasPr(entry) {
  return entry?.prUrl || entry?.gatePrUrl || entry?.status === 'pr-opened' || entry?.steps?.gate?.result?.url;
}

async function recordNeedsHuman(group, reason, decisions, entries) {
  for (const finding of group) {
    const fp = finding.fingerprint;
    if (hasPr(entries.get(fp))) continue;
    const decision = { decision: 'needs-human', reason };
    decisions.set(fp, { fingerprint: fp, ...decision });
    if (!entries.has(fp)) await upsertFinding(finding);
    await markStep(fp, 'triage', decision);
  }
}

function savedPlan(candidates, entries) {
  for (const finding of candidates) {
    const entry = entries.get(finding.fingerprint);
    if (entry?.targetVersion && !entry.steps?.gate?.done && entry.steps?.fix?.done && entry.steps.fix.result?.status === 'fixed') {
      const { targetVersion, installedVersions, breaking } = entry;
      return { finding, targetVersion, installedVersions, breaking };
    }
  }
  return null;
}

function isRequeued(entry) {
  return !hasPr(entry) && entry?.lastGateIssues?.some(({ rule }) => rule === 'manual-requeue');
}

function planPackage(candidates, group, versions, copies, entries) {
  const saved = savedPlan(candidates, entries);
  if (saved) return saved;
  const installedVersions = [...new Set([...group.map((finding) => finding.version), ...copies.map(([, entry]) => entry.version)].filter(Boolean))];
  const requeued = candidates.filter((finding) => isRequeued(entries.get(finding.fingerprint)));
  return (requeued.length && selectTarget(group, requeued, versions, installedVersions))
    || selectTarget(group, candidates, versions, installedVersions);
}

export async function planDependencies(findings, decisions, directory) {
  const groups = Map.groupBy(findings.filter((finding) => finding.tool === 'osv' && finding.package), (finding) => finding.package);
  if (!groups.size) return [];
  const [copies, ledger] = await Promise.all([readCopies(directory), list()]);
  const installed = Map.groupBy(copies, ([path, entry]) => entry.name ?? packageNameAt(path));
  const entries = new Map(ledger.map((entry) => [entry.fingerprint, entry]));
  const plans = [];
  for (const [name, group] of groups) {
    const packageCopies = installed.get(name) ?? [];
    const versions = fixedVersions(group);
    const reason = blockedReason(group, packageCopies.filter(([, entry]) => entry.inBundle || entry.bundled))
      ?? (versions.length ? null : 'no fixed version published');
    if (reason) {
      await recordNeedsHuman(group, reason, decisions, entries);
      continue;
    }
    const candidates = group.filter((finding) => decisions.get(finding.fingerprint)?.decision === 'auto-fix')
      .sort(rankFinding);
    const plan = planPackage(candidates, group, versions, packageCopies, entries);
    if (plan) plans.push(plan);
    else await recordNeedsHuman(candidates, 'no published fix clears the advisory for every copy', decisions, entries);
  }
  return plans;
}
