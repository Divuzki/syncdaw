import { BlockBlobClient } from "@azure/storage-blob";
import type { SyncApi } from "./sync";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Talks to the SyncDAW server with whichever sign-in this process has. */
export function createApi(server: () => string, doFetch: Fetch, headers: Record<string, string> = {}): SyncApi {
  return {
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      const res = await doFetch(`${server()}/api${path}`, {
        method,
        headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      }).catch(() => {
        throw new Error("Can't reach SyncDAW. Your files will sync when you're back online.");
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (!res.ok) throw Object.assign(new Error(data.error ?? "SyncDAW had a problem. It will be tried again."), { code: data.code });
      return data as T;
    },
    async upload(url, file) {
      await new BlockBlobClient(url).uploadFile(file, { blockSize: 8 << 20, concurrency: 4 });
    },
    download: (url) => fetch(url),
  };
}
