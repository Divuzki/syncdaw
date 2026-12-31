import { type FileInfo, cleanPath, isIgnoredFile } from "@syncdaw/shared";
import { QueryClient } from "@tanstack/react-query";

export class ApiFailure extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly extra: Record<string, unknown>) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiFailure("You're offline. Check your connection, then try again.", 0, "offline", {});
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiFailure(data.error ?? "Something went wrong on our side. Try again in a moment.", res.status, data.code ?? "error", data);
  return data as T;
}
export const post = <T = unknown>(path: string, body: unknown = {}) => api<T>(path, "POST", body);

export const queries = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: (n, err) => n < 2 && !(err instanceof ApiFailure && err.status >= 400 && err.status < 500) },
  },
});

async function hash(file: Blob, onProgress: (done: number) => void): Promise<string> {
  const { sha256 } = await import("@noble/hashes/sha2.js");
  const h = sha256.create();
  const step = 4 << 20;
  for (let at = 0; at < file.size; at += step) {
    h.update(new Uint8Array(await file.slice(at, at + step).arrayBuffer()));
    onProgress(Math.min(at + step, file.size));
  }
  return [...h.digest()].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface UploadProgress {
  path: string;
  fraction: number;
}

/** Reads, fingerprints and uploads one file straight to storage, then adds it to the session as a new version. */
export async function uploadFile(sessionId: string, file: File, rawPath: string, existing: FileInfo[], note: string | undefined, onProgress: (p: UploadProgress) => void) {
  const path = cleanPath(rawPath);
  if (!path) throw new Error(`Rename ${file.name} without special characters, then add it again.`);
  if (isIgnoredFile(path)) return;
  const sha256 = await hash(file, (n) => onProgress({ path, fraction: (n / Math.max(file.size, 1)) * 0.2 }));
  const baseVersion = existing.find((f) => f.path.toLowerCase() === path.toLowerCase())?.version ?? 0;
  const begin = await post<{ done: boolean; url: string; uploadId: string }>(`/sessions/${sessionId}/uploads`, { path, size: file.size, sha256, baseVersion, ...(note ? { note } : {}) });
  if (!begin.done) {
    const { BlockBlobClient } = await import("@azure/storage-blob");
    await new BlockBlobClient(begin.url).uploadData(file, { blockSize: 8 << 20, concurrency: 4, onProgress: (e) => onProgress({ path, fraction: 0.2 + (e.loadedBytes / Math.max(file.size, 1)) * 0.78 }) });
    await post(`/sessions/${sessionId}/uploads/${begin.uploadId}/complete`);
  }
  onProgress({ path, fraction: 1 });
}
