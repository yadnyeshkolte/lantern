// npm versions in OSV are concrete SemVer values, not manifest ranges.
function parse(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(version ?? '');
  return match && { core: match.slice(1, 4).map(Number), pre: match[4]?.split('.') ?? [] };
}

function compareIdentifiers(a, b) {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) return Number(a) - Number(b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : 1;
}

export function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (const [index, value] of x.core.entries()) if (value !== y.core[index]) return value - y.core[index];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let index = 0; index < Math.max(x.pre.length, y.pre.length); index++) {
    const order = compareIdentifiers(x.pre[index], y.pre[index]);
    if (order) return order;
  }
  return 0;
}

export function isCaretCompatible(from, to) {
  const base = parse(from);
  const target = parse(to);
  if (!base || !target || compareVersions(to, from) < 0) return false;
  const [major, minor, patch] = base.core;
  const upper = major > 0 ? `${major + 1}.0.0-0` : minor > 0 ? `0.${minor + 1}.0-0` : `0.0.${patch + 1}-0`;
  if (compareVersions(to, upper) >= 0) return false;
  return !target.pre.length || (base.pre.length > 0 && base.core.every((value, i) => target.core[i] === value));
}

export function highestVersion(versions) {
  return versions.reduce((highest, version) => {
    if (compareVersions(version, version) === null) return highest;
    return highest === null || compareVersions(version, highest) > 0 ? version : highest;
  }, null);
}
