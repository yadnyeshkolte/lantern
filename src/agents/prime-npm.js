import { copyFile, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { compareVersions } from '../versions.js';
import { lockName, manifestName, npmExec, npmFlags, npmTimeout, withNpmTemp } from './npm-files.js';

export const lockInstall = ['install', '--package-lock-only', ...npmFlags];

function updateManifest(manifest, name, targetVersion) {
  if (!name || compareVersions(targetVersion, targetVersion) === null) throw new Error('No concrete npm target version to prime');
  let direct = false;
  for (const key of ['dependencies', 'devDependencies']) {
    if (manifest[key] && Object.hasOwn(manifest[key], name)) {
      manifest[key][name] = targetVersion;
      direct = true;
    }
  }
  manifest.overrides = { ...manifest.overrides, [name]: direct ? `$${name}` : targetVersion };
  return manifest;
}

export async function primeNpm(finding, { worktree, exec = npmExec, tempRoot = tmpdir() }) {
  const [tree, root] = await Promise.all([realpath(worktree), realpath(tempRoot)]);
  const relativeRoot = relative(tree, root);
  if (!relativeRoot || !(relativeRoot === '..' || relativeRoot.startsWith(`..${sep}`))) {
    throw new Error('npm cache priming needs a temp directory outside the worktree');
  }
  return withNpmTemp('prime-npm', root, async (directory) => {
    const manifestPath = join(directory, manifestName);
    await Promise.all([
      copyFile(join(worktree, lockName), join(directory, lockName)),
      copyFile(join(worktree, manifestName), manifestPath),
    ]);
    const manifest = updateManifest(JSON.parse(await readFile(manifestPath, 'utf8')), finding.package, finding.targetVersion);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = await exec('npm', lockInstall, { cwd: directory, timeout: npmTimeout, maxBuffer: 4 * 1024 * 1024 });
    if (result?.code) throw new Error(result.stderr || result.stdout || `npm install exited ${result.code}`);
  });
}
