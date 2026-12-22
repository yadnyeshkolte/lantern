import { randomUUID } from 'node:crypto';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function removeLock(path) {
  try { await unlink(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function withStateLock(stateRoot, run) {
  const directory = join(stateRoot, 'locks');
  await mkdir(directory, { recursive: true });
  const own = `${process.pid}-${randomUUID()}.pid`;
  const path = join(directory, own);
  await writeFile(path, `${process.pid}\n`, { flag: 'wx' });
  try {
    // Publish before checking for peers. Concurrent starters can both refuse,
    // but cannot both enter; unique names let us unlink stale entries safely.
    for (const file of await readdir(directory)) {
      const pid = /^([1-9]\d*)-[\da-f-]+\.pid$/i.exec(file)?.[1];
      if (file === own || !pid) continue;
      if (isAlive(Number(pid))) throw new Error('Lantern state is locked by an active shift or requeue');
      await removeLock(join(directory, file));
    }
    return await run();
  } finally {
    await removeLock(path);
  }
}
