import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileInfo } from "@syncdaw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FolderSync, type SyncApi } from "./sync";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** A tiny stand-in with the same rules as the real server: versions only move forward. */
class FakeServer implements SyncApi {
  files = new Map<string, FileInfo & { body: string }>();
  blobs = new Map<string, string>();
  uploads = new Map<string, any>();
  n = 0;
  onUpload: () => Promise<void> = async () => {};
  put(path: string, body: string, base = this.files.get(path)?.version ?? 0) {
    const cur = this.files.get(path);
    if ((cur?.version ?? 0) !== base) throw Object.assign(new Error("newer"), { code: "newer_version" });
    const versionId = `v${++this.n}`;
    this.files.set(path, { id: cur?.id ?? `f${this.n}`, path, version: base + 1, versionId, size: body.length, sha256: sha(body), updatedAt: "", updatedBy: null, lockedBy: null, body });
    this.blobs.set(versionId, body);
  }
  async request<T>(method: string, path: string, body?: any): Promise<T> {
    if (method === "GET" && path.endsWith("/files")) return [...this.files.values()] as T;
    if (method === "GET") return { url: path.split("/").at(-2) } as T;
    if (method === "DELETE") {
      const f = [...this.files.values()].find((x) => path.includes(`/${x.id}?`));
      if (f) this.files.delete(f.path);
      return {} as T;
    }
    if (path.endsWith("/uploads")) {
      const uploadId = `u${++this.n}`;
      this.uploads.set(uploadId, { ...body });
      return { done: false, uploadId, url: uploadId } as T;
    }
    const u = this.uploads.get(path.split("/").at(-2)!);
    this.put(u.path, u.body, u.baseVersion);
    return {} as T;
  }
  async upload(url: string, file: string) {
    this.uploads.get(url).body = await readFile(file, "utf8");
    await this.onUpload();
  }
  async download(url: string) {
    return new Response(this.blobs.get(url));
  }
}

let server: FakeServer;
let a: string, b: string;
const open: FolderSync[] = [];
const link = async (dir: string) => {
  const s = new FolderSync("s1", dir, server, undefined, 0);
  open.push(s);
  await s.start();
  return s;
};
const see = async (dir: string) => {
  const out: Record<string, string> = {};
  for (const f of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const p = join(f.parentPath, f.name).slice(dir.length + 1);
    if (f.isFile() && !p.startsWith(".syncdaw")) out[p] = await readFile(join(dir, p), "utf8");
  }
  return out;
};
const edit = async (dir: string, path: string, text: string) => {
  await writeFile(join(dir, path), text);
  await utimes(join(dir, path), new Date(), new Date(Date.now() - 1000 - Math.random() * 1e6));
};

beforeEach(async () => {
  server = new FakeServer();
  a = await mkdtemp(join(tmpdir(), "sync-a-"));
  b = await mkdtemp(join(tmpdir(), "sync-b-"));
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.stop()));
  await Promise.all([a, b].map((d) => rm(d, { recursive: true, force: true })));
});

describe("two computers and a session", () => {
  it("share new files, edits and deletions", async () => {
    await mkdir(join(a, "Samples"));
    await edit(a, "Song.flp", "v1");
    await edit(a, "Samples/kick.wav", "boom");
    await edit(a, "~backup.tmp", "junk");
    const A = await link(a);
    const B = await link(b);
    expect(await see(b)).toEqual({ "Song.flp": "v1", "Samples/kick.wav": "boom" });
    await edit(b, "Song.flp", "v2");
    await B.run();
    await A.run();
    expect((await see(a))["Song.flp"]).toBe("v2");
    await rm(join(a, "Samples/kick.wav"));
    await A.run();
    await B.run();
    expect(await see(b)).toEqual({ "Song.flp": "v2" });
  });

  it("keep both versions when two people change the same file", async () => {
    await edit(a, "Song.flp", "v1");
    const A = await link(a);
    const B = await link(b);
    await edit(a, "Song.flp", "ada's");
    await edit(b, "Song.flp", "bo's");
    await A.run();
    await B.run();
    await A.run();
    for (const dir of [a, b]) {
      const files = await see(dir);
      expect(files["Song.flp"]).toBe("ada's");
      expect(Object.entries(files).find(([p]) => p.includes("my copy"))?.[1]).toBe("bo's");
    }
    expect(B.status.conflicts).toHaveLength(1);
  });

  it("prefer an edit over a deletion", async () => {
    await edit(a, "Song.flp", "v1");
    const A = await link(a);
    const B = await link(b);
    await rm(join(a, "Song.flp"));
    await edit(b, "Song.flp", "still working");
    await A.run();
    await B.run();
    await A.run();
    expect(await see(a)).toEqual({ "Song.flp": "still working" });
  });
});

it("moves removed files aside instead of destroying them", async () => {
  await edit(a, "Song.flp", "v1");
  const A = await link(a);
  server.files.clear();
  await A.run();
  expect(await see(a)).toEqual({});
  const kept = await readdir(join(a, ".syncdaw/removed"), { recursive: true });
  expect(kept.some((f) => f.endsWith("Song.flp"))).toBe(true);
});

it("pauses when most of the folder vanishes, until told it was meant", async () => {
  for (let i = 0; i < 8; i++) await edit(a, `t${i}.wav`, `${i}`);
  const A = await link(a);
  for (let i = 0; i < 7; i++) await rm(join(a, `t${i}.wav`));
  await A.run();
  expect(A.status.state).toBe("paused");
  expect(server.files.size).toBe(8);
  await A.resume();
  expect(server.files.size).toBe(1);
});

it("never treats a missing drive as deleted files", async () => {
  await edit(a, "Song.flp", "v1");
  const A = await link(a);
  await rm(a, { recursive: true });
  await A.run();
  expect(A.status).toMatchObject({ state: "error" });
  await mkdir(a);
  await A.run();
  expect(server.files.size).toBe(1);
});

it("remembers where it was after a restart, so nothing is mistaken for a conflict", async () => {
  await edit(a, "Song.flp", "v1");
  await (await link(a)).stop();
  server.put("Song.flp", "v2");
  const again = await link(a);
  expect(await see(a)).toEqual({ "Song.flp": "v2" });
  expect(again.status.conflicts).toEqual([]);
});

it("starts over if the file changes while it's being uploaded", async () => {
  await edit(a, "Song.flp", "half");
  let once = true;
  server.onUpload = async () => {
    if (once) await edit(a, "Song.flp", "complete");
    once = false;
  };
  await link(a);
  expect(server.files.get("Song.flp")!.body).toBe("complete");
});

it("throws away damaged downloads", async () => {
  server.put("Song.flp", "good");
  server.blobs.set("v1", "bad!");
  const A = await link(a);
  expect(A.status).toMatchObject({ state: "error", message: expect.stringContaining("damaged") });
  expect(await see(a)).toEqual({});
});

it("only clears a machine once everything is saved", async () => {
  await edit(a, "Song.flp", "v1");
  const A = await link(a);
  await edit(a, "Song.flp", "last change");
  await A.clear();
  expect(server.files.get("Song.flp")!.body).toBe("last change");
  expect(await readdir(a)).toEqual([]);
});
