import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { list, markStep, upsertFinding } from './ledger.js';
import { highestVersion } from './versions.js';
import { lockName, packageNameAt } from './agents/npm-files.js';
import { isMalicious } from './scanners/osv.js';

function bundledCopies(lock) {
  if (lock.packages) return Object.entries(lock.packages).filter(([, entry]) => entry.inBundle);
  // npm lockfile v1 represents the same flag as `bundled` in its dependency tree.
  const bundled = [];
  function walk(dependencies, prefix = '') {
    for (const [name, entry] of Object.entries(dependencies ?? {})) {
      const path = `${prefix}node_modules/${name}`;
      if (entry.bundled) bundled.push([path, entry]);
      walk(entry.dependencies, `${path}/`);
    }
  }
  walk(lock.dependencies);
  return bundled;
}

async function readBundled(directory) {
  try { return bundledCopies(JSON.parse(await readFile(join(directory, lockName), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function blockedReason(group, bundled) {
  if (group.some(isMalicious)) return 'malicious: remove it, do not bump it';
  const copy = bundled.find(([path, entry]) => group.some(({ package: name, version }) =>
    (entry.name ?? packageNameAt(path)) === name && entry.version === version));
  const parent = copy?.[0].split('/node_modules/').slice(0, -1).at(-1);
  return parent ? `bundled inside ${packageNameAt(parent)}; upgrade the parent` : null;
}

function hasPr(entry) {
  return entry?.prUrl || entry?.gatePrUrl || entry?.status === 'pr-opened' || entry?.steps?.gate?.result?.url;
}

export async function planDependencies(findings, decisions, directory) {
  const groups = Map.groupBy(findings.filter((finding) => finding.tool === 'osv' && finding.package), (finding) => finding.package);
  if (!groups.size) return new Map();
  const [bundled, ledger] = await Promise.all([readBundled(directory), list()]);
  const entries = new Map(ledger.map((entry) => [entry.fingerprint, entry]));
  const plans = new Map();
  for (const [name, group] of groups) {
    const reason = blockedReason(group, bundled);
    if (!reason) {
      plans.set(name, {
        targetVersion: highestVersion(group.map((finding) => finding.fixedVersion)),
        installedVersions: [...new Set(group.map((finding) => finding.version).filter(Boolean))],
      });
      continue;
    }
    for (const finding of group) {
      const fp = finding.fingerprint;
      if (hasPr(entries.get(fp))) continue;
      const decision = { decision: 'needs-human', reason };
      decisions.set(fp, { fingerprint: fp, ...decision });
      if (!entries.has(fp)) await upsertFinding(finding);
      await markStep(fp, 'triage', decision);
    }
  }
  return plans;
}
