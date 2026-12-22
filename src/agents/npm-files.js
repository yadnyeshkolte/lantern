import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const manifestName = 'package.json';
export const lockName = 'package-lock.json';
export const npmFiles = [manifestName, lockName];
export const npmFlags = ['--ignore-scripts', '--no-audit', '--no-fund'];
export const npmTimeout = 180_000;
export const npmExec = promisify(execFile);

export async function withNpmTemp(prefix, tempRoot = tmpdir(), run) {
  const directory = await mkdtemp(join(tempRoot, `lantern-${prefix}-`));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function commandError(error) {
  return String(error.stderr || error.message || error).trim();
}

export function packageNameAt(path) {
  return path.startsWith('node_modules/') ? path.split('node_modules/').at(-1) : path;
}
