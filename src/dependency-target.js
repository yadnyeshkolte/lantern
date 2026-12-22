import { affectsVersion } from './scanners/osv.js';
import { compareVersions, isCaretCompatible } from './versions.js';

const ids = (finding) => [finding.ruleId, ...(finding.aliases ?? [])].filter(Boolean);

export function fixedVersions(group) {
  const versions = group.flatMap((finding) => [finding.fixedVersion,
    ...(finding.affectedRanges ?? []).flat().map((event) => event.fixed)]);
  return [...new Set(versions.filter((version) => compareVersions(version, version) !== null))].sort(compareVersions);
}

function clears(target, advisory, related) {
  const order = compareVersions(target, advisory.fixedVersion);
  if (order === null || order < 0) return false;
  const advisoryIds = new Set(ids(advisory));
  return related.every((finding) => {
    if (finding !== advisory && !ids(finding).some((id) => advisoryIds.has(id))) return true;
    if (finding.affectedVersions?.some((version) => compareVersions(target, version) === 0)) return false;
    if (finding.affectedRanges?.length) return !affectsVersion(finding.affectedRanges, target);
    const order = compareVersions(target, finding.fixedVersion);
    return order !== null && order >= 0;
  });
}

export function selectTarget(group, candidates, versions, installedVersions) {
  const compatible = versions.filter((target) => installedVersions.every((from) => isCaretCompatible(from, target))).reverse();
  const safe = matchTarget(compatible, candidates, group);
  if (safe) return { ...safe, installedVersions, breaking: false };
  const fallback = matchTarget(versions, candidates, group);
  return fallback && { ...fallback, installedVersions, breaking: true };
}

function matchTarget(versions, candidates, group) {
  for (const targetVersion of versions) {
    const finding = candidates.find((item) => clears(targetVersion, item, group));
    if (finding) return { finding, targetVersion };
  }
  return null;
}
