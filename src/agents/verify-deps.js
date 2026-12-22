import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isMalicious, scanOsv } from '../scanners/osv.js';
import { commandError, lockName, manifestName, npmExec, npmFlags, npmTimeout, withNpmTemp } from './npm-files.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const registry = 'https://registry.npmjs.org';
const ok = { status: 'passed' };

async function checked(check) {
  try { return { ...ok, ...await check() }; }
  catch (error) { return { status: 'failed', reason: commandError(error) }; }
}

async function run(exec, cmd, args, options) {
  const result = await exec(cmd, args, options);
  if (result?.code || result?.signal) throw new Error(result.stderr || result.stdout || `${cmd} exited ${result.code ?? result.signal}`);
  return result?.stdout;
}

function validateRegistry(lock, base) {
  const missing = [];
  const external = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!isObject(entry)) throw new Error(`Invalid lockfile entry: ${path}`);
    if (!path || entry.inBundle || entry.link) continue;
    if (/^https?:\/\//i.test(entry.resolved ?? '') && (typeof entry.integrity !== 'string' || !entry.integrity.trim())) missing.push(path);
    if (isDeepStrictEqual(entry, base.packages?.[path])) continue;
    if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(`${registry}/`)) external.push(path);
  }
  if (missing.length || external.length) {
    const issues = [];
    if (missing.length) issues.push(`Regenerate the lockfile with npm; missing integrity hashes: ${missing.join(', ')}`);
    if (external.length) issues.push(`Resolve changed or new entries from ${registry}/: ${external.join(', ')}`);
    throw new Error(issues.join('; '));
  }
}

async function install(manifest, lockText, { exec, tempRoot }) {
  return withNpmTemp('npm-ci', tempRoot, async (directory) => {
    await Promise.all([
      writeFile(join(directory, manifestName), manifest),
      writeFile(join(directory, lockName), lockText),
    ]);
    await run(exec, 'npm', ['ci', ...npmFlags], { cwd: directory, timeout: npmTimeout, maxBuffer: 4 * 1024 * 1024 });
  });
}

async function scanLock(lockText, { scanner, tempRoot, scanTimeout }) {
  return withNpmTemp('osv-verify', tempRoot, async (directory) => {
    await writeFile(join(directory, lockName), lockText);
    const controller = new AbortController();
    let timer;
    try {
      const findings = await Promise.race([
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('OSV lockfile scan timed out'));
            controller.abort();
          }, scanTimeout);
        }),
        scanner(directory, { signal: controller.signal, timeout: scanTimeout }),
      ]);
      if (!Array.isArray(findings) || findings.some((finding) => !validFinding(finding))) throw new Error('Invalid OSV findings');
      return findings;
    } finally {
      clearTimeout(timer);
    }
  });
}

function validFinding(finding) {
  return typeof finding?.ruleId === 'string' && typeof finding.package === 'string' && typeof finding.version === 'string'
    && (finding.aliases === undefined || Array.isArray(finding.aliases) && finding.aliases.every((alias) => typeof alias === 'string'));
}

const maliciousKey = (finding) => JSON.stringify([finding.package, finding.version, finding.ruleId]);

function advisoryKey(findings) {
  // Collect alias links from both scans before comparing, including indirect matches.
  const parents = new Map();
  const root = (id) => {
    while (parents.has(id)) id = parents.get(id);
    return id;
  };
  for (const { ruleId, aliases } of findings) {
    for (const alias of aliases ?? []) {
      const primary = root(ruleId);
      const other = root(alias);
      if (primary !== other) parents.set(other, primary);
    }
  }
  return ({ package: pkg, ruleId }) => JSON.stringify([pkg, root(ruleId)]);
}

function advisoryChanges(current, base, fixedPackage, keyOf) {
  const baseKeys = new Set(base.map(keyOf));
  const seen = new Set();
  const remainingAdvisories = [];
  const introducedAdvisories = [];
  // Pick one stable candidate record when aliases or multiple installed versions are reported.
  const sorted = current.toSorted((a, b) => a.package.localeCompare(b.package)
    || a.ruleId.localeCompare(b.ruleId) || a.version.localeCompare(b.version));
  for (const item of sorted) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!baseKeys.has(key)) introducedAdvisories.push({ package: item.package, version: item.version, ruleId: item.ruleId });
    else if (item.package === fixedPackage) remainingAdvisories.push(item.ruleId);
  }
  return { remainingAdvisories, introducedAdvisories };
}

async function verifyAdvisories(finding, lockText, baseText, options) {
  const [currentScan, baseScan] = await Promise.allSettled([scanLock(lockText, options), scanLock(baseText, options)]);
  if (currentScan.status === 'rejected') throw currentScan.reason;
  if (baseScan.status === 'rejected') throw baseScan.reason;
  const current = currentScan.value;
  const base = baseScan.value;
  const baseMalicious = new Set(base.filter(isMalicious).map(maliciousKey));
  const newMalicious = current.filter((item) => isMalicious(item) && !baseMalicious.has(maliciousKey(item)));
  const keyOf = advisoryKey([...base, ...current, finding]);
  const target = keyOf(finding);
  const remaining = current.filter((item) => keyOf(item) === target);
  const issues = [];
  if (remaining.length) issues.push(`Clear ${finding.ruleId} from every copy of ${finding.package}; still reported at ${[...new Set(remaining.map((item) => item.version))].join(', ')}`);
  if (newMalicious.length) issues.push(`Remove new malicious dependencies: ${newMalicious.map((item) => `${item.package}@${item.version} (${item.ruleId})`).join(', ')}`);
  if (issues.length) throw new Error(issues.join('; '));
  return advisoryChanges(current, base, finding.package, keyOf);
}

function parseLocks(lockText, baseText) {
  const lock = JSON.parse(lockText);
  const base = JSON.parse(baseText);
  if (!isObject(lock?.packages)) throw new Error('Generate an npm lockfile with a packages map');
  if (!isObject(base)) throw new Error('Base npm lockfile must be a JSON object');
  return { lock, base };
}

async function readBaseLock(baseRef, finding, { show, git }) {
  try { return await show(baseRef, lockName); }
  catch (error) {
    // A non-OSV change may add the repository's first lockfile. Treat every entry as new.
    if (finding.tool !== 'osv' && !(await git(['ls-tree', '--name-only', baseRef, '--', lockName])).trim()) return '{}';
    throw error;
  }
}

export async function verifyDeps(finding, {
  worktree, baseBranch, baseRef, exec = npmExec, scanner = scanOsv, tempRoot, scanTimeout = npmTimeout,
} = {}) {
  const checks = {};
  let lockText, baseText, lock, base;
  const git = (args) => run(exec, 'git', args, { cwd: worktree, maxBuffer: 32 * 1024 * 1024 });
  const show = (ref, path) => git(['show', `${ref}:${path}`]);
  checks.lockfile = await checked(async () => {
    const baseCommit = baseRef ?? (await git(['merge-base', baseBranch, 'HEAD'])).trim();
    [lockText, baseText] = await Promise.all([show('HEAD', lockName), readBaseLock(baseCommit, finding, { show, git })]);
    ({ lock, base } = parseLocks(lockText, baseText));
  });
  if (checks.lockfile.status === 'passed') {
    checks.integrity = await checked(() => validateRegistry(lock, base));
    const jobs = {
      'npm ci': async () => install(await show('HEAD', manifestName), lockText, { exec, tempRoot }),
    };
    if (finding.tool === 'osv') jobs.osv = () => verifyAdvisories(finding, lockText, baseText, { scanner, tempRoot, scanTimeout });
    // Don't install a lockfile with untrusted URLs or missing hashes.
    if (checks.integrity.status === 'passed') {
      await Promise.all(Object.entries(jobs).map(async ([name, job]) => { checks[name] = await checked(job); }));
    }
  }
  const reason = Object.entries(checks).filter(([, result]) => result.status === 'failed')
    .map(([name, result]) => `${name}: ${result.reason}`).join('; ');
  return { status: reason ? 'failed' : 'passed', checks, reason: reason || null };
}
