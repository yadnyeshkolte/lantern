import { randomUUID } from 'node:crypto';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';

export async function archiveCheckpoint(checkpointRoot, fp) {
  const archive = join(checkpointRoot, 'failed');
  await mkdir(archive, { recursive: true });
  try {
    await rename(join(checkpointRoot, `${fp}.json`), join(archive, `${fp}-${Date.now()}-${randomUUID()}.json`));
    return true;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
