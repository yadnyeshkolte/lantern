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

export function highestVersion(versions) {
  return versions.reduce((highest, version) => {
    if (compareVersions(version, version) === null) return highest;
    return highest === null || compareVersions(version, highest) > 0 ? version : highest;
  }, null);
}
