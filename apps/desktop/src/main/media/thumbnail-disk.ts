import fs from 'node:fs/promises';
import path from 'node:path';
import type { ThumbnailDisk } from '@raag/infrastructure';

/**
 * v0.31.1: the on-disk thumbnail cache (`<userData>/thumbnails/<sha1>-<sm|md>.jpg`). Keys are content hashes built by the thumbnail
 * service, and are checked again here, so no path can ever come from outside. Writes are atomic (`.partial` then rename); the folder is
 * trimmed to a size budget (oldest first) at start. Deleting the folder is always safe: thumbnails are simply rebuilt.
 */
const KEY = /^[0-9a-f]{40}-(sm|md)$/;
export const THUMBNAIL_DISK_BUDGET_BYTES = 200 * 1024 * 1024;

export function createThumbnailDisk(directory: string): ThumbnailDisk & { prune(budgetBytes?: number): Promise<number> } {
  let ready: Promise<void> | undefined;
  const ensure = (): Promise<void> => (ready ??= fs.mkdir(directory, { recursive: true }).then(() => undefined));
  const file = (key: string): string => {
    if (!KEY.test(key)) throw new Error('invalid thumbnail key');
    return path.join(directory, `${key}.jpg`);
  };
  return {
    async read(key) {
      try {
        return new Uint8Array(await fs.readFile(file(key)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async write(key, jpeg) {
      await ensure();
      const target = file(key);
      const partial = `${target}.${process.pid}.partial`;
      await fs.writeFile(partial, jpeg);
      await fs.rename(partial, target);
    },
    /** Deletes the oldest files until the folder fits the budget. Returns how many were removed. */
    async prune(budgetBytes = THUMBNAIL_DISK_BUDGET_BYTES) {
      let names: string[];
      try {
        names = await fs.readdir(directory);
      } catch {
        return 0;
      }
      const entries: { full: string; size: number; time: number }[] = [];
      for (const name of names) {
        const full = path.join(directory, name);
        try {
          const stat = await fs.stat(full);
          if (stat.isFile()) entries.push({ full, size: stat.size, time: stat.mtimeMs });
        } catch {
          /* vanished */
        }
      }
      let total = entries.reduce((sum, e) => sum + e.size, 0);
      let removed = 0;
      for (const entry of entries.sort((a, b) => a.time - b.time)) {
        if (total <= budgetBytes) break;
        try {
          await fs.rm(entry.full);
          total -= entry.size;
          removed += 1;
        } catch {
          /* in use: leave it */
        }
      }
      return removed;
    },
  };
}
