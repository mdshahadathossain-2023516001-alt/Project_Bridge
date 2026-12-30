import { createClient } from '@supabase/supabase-js';
import type { BackupStore } from './store.js';

const PAGE = 100;
const CONTENT_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** One Supabase Storage bucket, as the backup and the restore need it. */
export interface ImageBucket {
  name: string;
  list(): Promise<string[]>;
  download(path: string): Promise<Buffer>;
  upload(path: string, data: Buffer): Promise<void>;
}

export function supabaseBuckets(url: string, serviceKey: string) {
  const { storage } = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  /** `createAs` makes a missing bucket; without it a missing bucket is an error, not an empty one. */
  return async function open(name: string, createAs?: { public: boolean }): Promise<ImageBucket> {
    const found = await storage.getBucket(name);
    if (found.error) {
      const made = createAs ? await storage.createBucket(name, createAs) : found;
      if (made.error) throw new Error(`Image bucket ${name} cannot be opened: ${made.error.message}`);
    }
    const bucket = storage.from(name);

    async function walk(folder: string): Promise<string[]> {
      const files: string[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await bucket.list(folder, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } });
        if (error) throw new Error(`Image bucket ${name} cannot be listed: ${error.message}`);
        for (const entry of data) {
          const path = folder ? `${folder}/${entry.name}` : entry.name;
          // Supabase lists a folder as an entry without an id.
          if (entry.id === null) files.push(...(await walk(path)));
          else files.push(path);
        }
        if (data.length < PAGE) return files;
      }
    }

    return {
      name,
      list: () => walk(''),
      async download(path) {
        const { data, error } = await bucket.download(path);
        if (error) throw new Error(`Image ${path} cannot be read: ${error.message}`);
        return Buffer.from(await data.arrayBuffer());
      },
      async upload(path, data) {
        const contentType = CONTENT_TYPES[path.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';
        const { error } = await bucket.upload(path, data, { contentType, upsert: false });
        if (error) throw new Error(`Image ${path} cannot be saved: ${error.message}`);
      },
    };
  };
}

const prefixOf = (bucket: ImageBucket) => `images/${bucket.name}/`;

/** Copies images the backup does not have yet. An image never changes under the same name, so old ones are skipped. */
export async function backupImages(store: BackupStore, bucket: ImageBucket): Promise<{ total: number; copied: number }> {
  const saved = new Set((await store.list(prefixOf(bucket))).map((o) => o.name));
  const paths = await bucket.list();
  const missing = paths.filter((path) => !saved.has(prefixOf(bucket) + path));
  for (const path of missing) await store.put(prefixOf(bucket) + path, await bucket.download(path));
  return { total: paths.length, copied: missing.length };
}

/** Puts back the images the bucket does not have. */
export async function restoreImages(store: BackupStore, bucket: ImageBucket): Promise<{ total: number; copied: number }> {
  const present = new Set(await bucket.list());
  const saved = await store.list(prefixOf(bucket));
  let copied = 0;
  for (const object of saved) {
    const path = object.name.slice(prefixOf(bucket).length);
    if (present.has(path)) continue;
    await bucket.upload(path, await store.get(object));
    copied++;
  }
  return { total: saved.length, copied };
}
