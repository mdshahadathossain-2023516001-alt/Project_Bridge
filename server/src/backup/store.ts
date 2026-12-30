import { createHash } from 'node:crypto';

const ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

const md5 = (data: Buffer) => createHash('md5').update(data).digest('base64');

export interface StoredObject {
  name: string;
  size: number;
  md5: string;
}

/**
 * The backup bucket in Oracle Object Storage, reached through a pre-authenticated request: a secret
 * address that can list, read and write the bucket but never delete from it. Anyone holding the
 * address can read every backup, so no message from here may contain it.
 */
export class BackupStore {
  constructor(
    private url: string,
    private retryDelayMs = 5000,
  ) {
    if (!/^(https:\/\/|http:\/\/127\.0\.0\.1:).+\/o\/$/.test(url)) {
      throw new Error('BACKUP_PAR_URL must be the full pre-authenticated request address, starting with https:// and ending with /o/.');
    }
  }

  /** Every object under a prefix. Oracle returns long lists in pages. */
  async list(prefix: string): Promise<StoredObject[]> {
    const objects: StoredObject[] = [];
    let start: string | undefined;
    do {
      const query = new URLSearchParams({ prefix, fields: 'name,size,md5', ...(start && { start }) });
      const res = await this.request(`list ${prefix}`, `?${query}`);
      const page = (await res.json()) as { objects: StoredObject[]; nextStartWith?: string | null };
      objects.push(...page.objects);
      start = page.nextStartWith ?? undefined;
    } while (start);
    return objects;
  }

  /** Uploads, then reads the stored size and checksum back, so a damaged upload is never taken for a backup. */
  async put(name: string, data: Buffer): Promise<void> {
    await this.request(`upload ${name}`, encodeURI(name), { method: 'PUT', body: new Uint8Array(data) });
    const stored = (await this.list(name)).find((o) => o.name === name);
    if (stored?.size !== data.length || stored.md5 !== md5(data)) throw new Error(`Backup storage did not keep ${name} correctly.`);
  }

  async get(object: StoredObject): Promise<Buffer> {
    const res = await this.request(`download ${object.name}`, encodeURI(object.name));
    const data = Buffer.from(await res.arrayBuffer());
    if (md5(data) !== object.md5) throw new Error(`${object.name} is damaged: its checksum does not match.`);
    return data;
  }

  private async request(what: string, path: string, init?: RequestInit): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let problem: string;
      try {
        const res = await fetch(this.url + path, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (res.ok) return res;
        problem = `answered ${res.status}`;
        // An expired or mistyped address stays wrong, so only temporary failures are tried again.
        if (res.status < 500 && res.status !== 429) attempt = ATTEMPTS;
      } catch {
        problem = 'could not be reached';
      }
      if (attempt >= ATTEMPTS) throw new Error(`Backup storage ${problem} (${what}).`);
      await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
    }
  }
}
