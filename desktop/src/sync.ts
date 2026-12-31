import { createHash } from "node:crypto";
import { type FSWatcher, createReadStream, createWriteStream, watch } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, join, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type FileInfo, cleanPath, isIgnoredFile } from "@syncdaw/shared";

export interface SyncApi {
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** Sends a file to a signed storage link. */
  upload(url: string, file: string): Promise<void>;
  download(url: string): Promise<Response>;
}
export interface SyncEvent {
  state: "syncing" | "synced" | "paused" | "error";
  pending: number;
  message: string | null;
  conflicts: string[];
}

/** What a file looked like, here and on the server, when they last matched. */
interface Known {
  path: string;
  fileId: string;
  version: number;
  sha256: string;
  size: number;
  mtimeMs: number;
}
interface Local {
  path: string;
  sha256: string;
  size: number;
  mtimeMs: number;
}
export type Action =
  | { do: "pull"; path: string; remote: FileInfo }
  | { do: "push"; path: string; base: number }
  | { do: "delete-local"; path: string }
  | { do: "delete-remote"; path: string; fileId: string; version: number }
  | { do: "conflict"; path: string; remote: FileInfo }
  | { do: "note"; path: string; remote: FileInfo };

const key = (p: string) => p.toLowerCase();

/** Compares three things - here, the server, and the last time they matched - and decides what to do. Changes nothing. */
export function plan(local: Map<string, Local>, remote: Map<string, FileInfo>, known: Map<string, Known>): Action[] {
  const out: Action[] = [];
  for (const k of new Set([...local.keys(), ...remote.keys(), ...known.keys()])) {
    const l = local.get(k);
    const r = remote.get(k);
    const base = known.get(k);
    const path = r?.path ?? l?.path ?? base!.path;
    const localChanged = l?.sha256 !== base?.sha256;
    const remoteChanged = r?.version !== base?.version;
    if (l && r) {
      if (l.sha256 === r.sha256) out.push({ do: "note", path, remote: r });
      else if (localChanged && remoteChanged) out.push({ do: "conflict", path, remote: r });
      else if (localChanged) out.push({ do: "push", path, base: r.version });
      else out.push({ do: "pull", path, remote: r });
    } else if (l) {
      // Gone from the server. Follow, unless it was changed here since: work is never thrown away.
      if (base && !localChanged) out.push({ do: "delete-local", path });
      else out.push({ do: "push", path, base: 0 });
    } else if (r) {
      if (base && !remoteChanged) out.push({ do: "delete-remote", path, fileId: r.id, version: r.version });
      else out.push({ do: "pull", path, remote: r });
    }
  }
  return out;
}

const hashFile = async (file: string) => {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer);
  return h.digest("hex");
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const codeOf = (err: unknown) => (err as { code?: string }).code;

/** Keeps a folder and a session matched, in both directions. */
export class FolderSync {
  private known = new Map<string, Known>();
  private hashes = new Map<string, Local>();
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private soon?: NodeJS.Timeout;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private massDeleteOk = false;
  private conflicts: string[] = [];
  /** Credited with saves made on a shared studio machine. */
  actor: string | null = null;
  status: SyncEvent = { state: "syncing", pending: 0, message: null, conflicts: [] };

  constructor(
    readonly sessionId: string,
    readonly folder: string,
    private api: SyncApi,
    private onStatus: (s: SyncEvent) => void = () => {},
    /** A file must stop changing for this long before it's read, because DAWs write big files slowly. */
    private settleMs = 1500,
  ) {}

  private meta = (...p: string[]) => join(this.folder, ".syncdaw", ...p);
  private abs = (path: string) => join(this.folder, ...path.split("/"));

  async start() {
    await mkdir(this.meta(), { recursive: true });
    const saved = await readFile(this.meta("state.json"), "utf8").catch(() => null);
    if (saved) {
      const s = JSON.parse(saved) as { sessionId: string; files: Known[] };
      // A folder copied from another session must not have its history mistaken for this one's.
      if (s.sessionId === this.sessionId) this.known = new Map(s.files.map((f) => [key(f.path), f]));
    }
    try {
      this.watcher = watch(this.folder, { recursive: true }, (_e, name) => {
        if (!name || !isIgnoredFile(String(name).split(sep).join("/"))) this.poke();
      });
      this.watcher.on("error", () => {});
    } catch {
      // Some network drives can't be watched. The timer below still catches everything.
    }
    this.timer = setInterval(() => void this.run(), 30_000);
    await this.run();
  }

  async stop() {
    this.stopped = true;
    this.watcher?.close();
    clearInterval(this.timer);
    clearTimeout(this.soon);
    await this.running;
  }

  /** Something may have changed: check shortly, once things go quiet. */
  poke() {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => void this.run(), 400);
  }

  /** The person confirmed that a big deletion was on purpose. */
  resume() {
    this.massDeleteOk = true;
    return this.run();
  }

  /** Brings both sides level. Calls that overlap share one pass, then run once more. */
  run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.pass().catch((err: Error) => this.report("error", 0, err.message));
      } while (this.again && !this.stopped);
    })().finally(() => (this.running = null));
    return this.running;
  }

  private report(state: SyncEvent["state"], pending: number, message: string | null = null) {
    this.status = { state, pending, message, conflicts: this.conflicts };
    this.onStatus(this.status);
  }

  private async scan(): Promise<{ files: Map<string, Local>; unsettled: Set<string> }> {
    const files = new Map<string, Local>();
    const unsettled = new Set<string>();
    // If the folder itself is missing (an unplugged drive), stop here: it's not "everything was deleted".
    const names = await readdir(this.folder, { recursive: true, withFileTypes: true }).catch(() => {
      throw new Error("The folder can't be found. If it's on a drive, plug it in.");
    });
    if (!(await stat(this.meta()).catch(() => null))) throw new Error("This folder was moved or replaced. Link it again to carry on.");
    for (const n of names) {
      if (!n.isFile()) continue;
      const full = join(n.parentPath, n.name);
      const path = cleanPath(full.slice(this.folder.length + 1).split(sep).join("/"));
      if (!path || isIgnoredFile(path)) continue;
      const k = key(path);
      const s = await stat(full).catch(() => null);
      if (!s) continue;
      if (Date.now() - s.mtimeMs < this.settleMs && Date.now() >= s.mtimeMs) {
        unsettled.add(k);
        continue;
      }
      const cached = this.hashes.get(k);
      const base = this.known.get(k);
      const seen = [cached, base].find((c) => c && c.size === s.size && c.mtimeMs === s.mtimeMs);
      const entry: Local = { path, size: s.size, mtimeMs: s.mtimeMs, sha256: seen?.sha256 ?? (await hashFile(full)) };
      this.hashes.set(k, entry);
      files.set(k, entry);
    }
    return { files, unsettled };
  }

  private async pass() {
    const [{ files: local, unsettled }, list] = await Promise.all([this.scan(), this.api.request<FileInfo[]>("GET", `/sessions/${this.sessionId}/files`)]);
    const remote = new Map(list.map((f) => [key(f.path), f]));
    const actions = plan(local, remote, this.known).filter((a) => !unsettled.has(key(a.path)));
    const work = actions.filter((a) => a.do !== "note");

    const losing = work.filter((a) => a.do === "delete-remote").length;
    if (losing >= 5 && losing > this.known.size / 2 && !this.massDeleteOk) {
      this.report("paused", losing, `${losing} files are missing from this folder. Syncing is paused so they aren't removed for everyone.`);
      return;
    }
    this.massDeleteOk = false;

    let left = work.length;
    if (left) this.report("syncing", left);
    let problem: string | null = null;
    for (const a of actions) {
      if (this.stopped) break;
      try {
        await this.apply(a, local.get(key(a.path)));
      } catch (err) {
        // Someone else got there first, so look again. Anything else is worth telling the person.
        if (codeOf(err) === "newer_version" || codeOf(err) === "changed") this.again = true;
        else problem ??= (err as Error).message;
      }
      if (a.do !== "note") this.report("syncing", --left);
    }
    for (const [k] of this.known) if (!local.has(k) && !remote.has(k) && !unsettled.has(k)) this.known.delete(k);
    await this.save();
    if (unsettled.size && !this.stopped) {
      clearTimeout(this.soon);
      this.soon = setTimeout(() => void this.run(), this.settleMs);
    }
    if (problem) this.report("error", 0, problem);
    else if (!this.again) this.report(unsettled.size ? "syncing" : "synced", unsettled.size);
  }

  private remember(r: Pick<FileInfo, "path" | "id" | "version" | "sha256">, l: { size: number; mtimeMs: number }) {
    this.known.set(key(r.path), { path: r.path, fileId: r.id, version: r.version, sha256: r.sha256, size: l.size, mtimeMs: l.mtimeMs });
  }

  private async apply(a: Action, local?: Local) {
    switch (a.do) {
      case "note":
        return this.remember(a.remote, local!);
      case "pull":
        return this.pull(a.remote, local);
      case "push":
        return this.push(local!, a.base);
      case "delete-remote":
        await this.api.request("DELETE", `/sessions/${this.sessionId}/files/${a.fileId}?baseVersion=${a.version}`);
        return void this.known.delete(key(a.path));
      case "delete-local": {
        // Moved aside, not destroyed.
        const to = this.meta("removed", `${Date.now()}`, a.path);
        await mkdir(dirname(to), { recursive: true });
        await rename(this.abs(local!.path), to);
        return void this.known.delete(key(a.path));
      }
      case "conflict": {
        // Two people changed it. Keep both: theirs under the shared name, ours beside it.
        const ext = extname(local!.path);
        const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
        const mine = `${local!.path.slice(0, local!.path.length - ext.length)} (my copy ${stamp})${ext}`;
        await rename(this.abs(local!.path), this.abs(mine));
        this.conflicts = [...this.conflicts, mine].slice(-20);
        await this.pull(a.remote);
        const s = await stat(this.abs(mine));
        return this.push({ path: mine, sha256: local!.sha256, size: s.size, mtimeMs: s.mtimeMs }, 0);
      }
    }
  }

  private async pull(r: FileInfo, replacing?: Local) {
    const { url } = await this.api.request<{ url: string }>("GET", `/sessions/${this.sessionId}/versions/${r.versionId}/url`);
    const tmp = this.meta(`incoming-${r.versionId}`);
    try {
      const res = await this.api.download(url);
      if (!res.ok || !res.body) throw new Error(`Couldn't download ${r.path}. It will be tried again.`);
      const h = createHash("sha256");
      const body = Readable.fromWeb(res.body as never);
      body.on("data", (c: Buffer) => h.update(c));
      await pipeline(body, createWriteStream(tmp));
      if (h.digest("hex") !== r.sha256) throw new Error(`${r.path} arrived damaged. It will be tried again.`);
      const target = this.abs(replacing?.path ?? r.path);
      // The file may have been saved here while the download ran.
      const now = await stat(target).catch(() => null);
      if (now ? !replacing || now.mtimeMs !== replacing.mtimeMs || now.size !== replacing.size : !!replacing) throw Object.assign(new Error("changed"), { code: "changed" });
      await mkdir(dirname(target), { recursive: true });
      await rename(tmp, target);
      const s = await stat(target);
      this.hashes.set(key(r.path), { path: r.path, sha256: r.sha256, size: s.size, mtimeMs: s.mtimeMs });
      this.remember(r, s);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  private async push(l: Local, base: number) {
    const begin = await this.api.request<{ done: boolean; url?: string; uploadId?: string }>("POST", `/sessions/${this.sessionId}/uploads`, {
      path: l.path,
      size: l.size,
      sha256: l.sha256,
      baseVersion: base,
      ...(this.actor ? { actorId: this.actor } : {}),
    });
    if (!begin.done) {
      await this.api.upload(begin.url!, this.abs(l.path));
      const s = await stat(this.abs(l.path)).catch(() => null);
      if (!s || s.mtimeMs !== l.mtimeMs || s.size !== l.size) throw Object.assign(new Error("changed"), { code: "changed" });
      await this.api.request("POST", `/sessions/${this.sessionId}/uploads/${begin.uploadId}/complete`, {});
    }
    // The next pass reads the new version number from the server and notes the match.
    this.again = true;
  }

  private async save() {
    const tmp = this.meta("state.tmp");
    await writeFile(tmp, JSON.stringify({ sessionId: this.sessionId, files: [...this.known.values()] }));
    await rename(tmp, this.meta("state.json"));
  }

  /** Waits for files to settle and everything to be uploaded. False if that didn't happen in time. */
  async flush(ms = 40_000): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await wait(Math.min(300, this.settleMs))) {
      await this.run();
      if (this.status.state === "synced") return true;
    }
    return false;
  }

  /** Takes the files off this machine. Refuses unless every one of them is safely on the server. */
  async clear() {
    if (!(await this.flush())) throw new Error("Some files haven't been saved yet, so nothing was removed.");
    await this.stop();
    for (const f of this.known.values()) await unlink(this.abs(f.path)).catch(() => {});
    await rm(this.meta(), { recursive: true, force: true });
  }
}
