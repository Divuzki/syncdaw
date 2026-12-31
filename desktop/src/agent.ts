import { mkdir, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { BrowserWindow, app, ipcMain, powerSaveBlocker, screen } from "electron";
import { createApi } from "./api";
import { ScreenHost, platform } from "./platform";
import { FolderSync } from "./sync";

interface AgentConfig {
  serverUrl: string;
  token: string;
  dawId: string;
}

/** Azure hands each studio its settings through the instance metadata service; containers use the environment. */
async function readConfig(): Promise<AgentConfig> {
  const { SYNCDAW_URL, SYNCDAW_TOKEN, SYNCDAW_DAW } = process.env;
  if (SYNCDAW_URL && SYNCDAW_TOKEN) return { serverUrl: SYNCDAW_URL.replace(/\/+$/, ""), token: SYNCDAW_TOKEN, dawId: SYNCDAW_DAW ?? "" };
  const res = await fetch("http://169.254.169.254/metadata/instance/compute/userData?api-version=2021-01-01&format=text", { headers: { Metadata: "true" }, signal: AbortSignal.timeout(5000) });
  const text = Buffer.from(await res.text(), "base64").toString("utf8");
  const c = JSON.parse(text) as AgentConfig;
  if (!c.serverUrl || !c.token) throw new Error("studio settings are incomplete");
  return c;
}

/** The studio's side of SyncDAW: streams the screen, plays everyone's input, and saves the project as it changes. */
export async function runAgent() {
  // Local development runs over plain http, where browsers refuse to record the screen or sound.
  if (process.env.SYNCDAW_URL?.startsWith("http://")) app.commandLine.appendSwitch("unsafely-treat-insecure-origin-as-secure", new URL(process.env.SYNCDAW_URL).origin);
  await app.whenReady();
  let config: AgentConfig | undefined;
  while (!config) {
    config = await readConfig().catch((err) => void console.error("waiting for settings:", (err as Error).message));
    if (!config) await new Promise((r) => setTimeout(r, 3000));
  }
  const { serverUrl, token } = config;
  const origin = new URL(serverUrl).origin;
  const api = createApi(() => serverUrl, fetch, { authorization: `Bearer ${token}` });
  const root = join(homedir(), "SyncDAW");
  const host = new ScreenHost();
  host.install();
  host.allow(screen.getPrimaryDisplay());
  powerSaveBlocker.start("prevent-display-sleep");

  let sync: FolderSync | null = null;
  ipcMain.on("info", (e) => (e.returnValue = e.senderFrame && new URL(e.senderFrame.url).origin === origin ? { kind: "agent", platform, version: app.getVersion(), token } : null));
  const trusted = (e: { senderFrame: { url: string } | null }) => !!e.senderFrame && new URL(e.senderFrame.url).origin === origin;

  ipcMain.on("host:input", (e, events) => trusted(e) && host.input(events));
  ipcMain.on("agent:actor", (e, id) => trusted(e) && sync && (sync.actor = typeof id === "string" ? id : sync.actor));
  ipcMain.handle("host:start", () => true);
  ipcMain.handle("host:stop", () => {});
  ipcMain.handle("agent:save", async (e) => {
    if (trusted(e)) await sync?.flush();
  });
  ipcMain.on("sync:poke", (e) => trusted(e) && sync?.poke());
  ipcMain.handle("agent:open", async (e, sessionId: unknown) => {
    if (!trusted(e)) return;
    if (sync?.sessionId === sessionId) return;
    // Only the open session's files are ever on the machine, so guests can't wander into another project.
    if (sync) await sync.clear();
    sync = null;
    if (typeof sessionId !== "string") return;
    const folder = join(root, "Session");
    await mkdir(folder, { recursive: true });
    // After a restart the folder may hold another session that finished uploading but was never cleared.
    const left = await readdir(folder);
    if (left.length) {
      const { readFile } = await import("node:fs/promises");
      const state = await readFile(join(folder, ".syncdaw", "state.json"), "utf8").then(JSON.parse, () => null);
      if (state && state.sessionId !== sessionId) await rm(folder, { recursive: true, force: true }).then(() => mkdir(folder, { recursive: true }));
    }
    sync = new FolderSync(sessionId, folder, api, (s) => e.sender.isDestroyed() || e.sender.send("sync:changed", { ...s, sessionId, folder }));
    await sync.start();
  });

  const win = new BrowserWindow({
    width: 320,
    height: 200,
    show: false,
    webPreferences: { preload: join(__dirname, "preload.cjs"), backgroundThrottling: false },
  });
  win.webContents.session.setPermissionRequestHandler((wc, permission, done) => done(new URL(wc.getURL()).origin === origin && ["media", "display-capture"].includes(permission)));
  win.webContents.on("will-navigate", (e, url) => new URL(url).origin !== origin && e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("console-message", (e) => console.log("[page]", e.message));
  const load = () => win.loadURL(`${serverUrl}/agent`).catch(() => {});
  // The page is the studio's lifeline. Whatever happens to it, load it again.
  win.webContents.on("did-fail-load", () => setTimeout(load, 3000));
  win.webContents.on("render-process-gone", () => setTimeout(load, 1000));
  await load();
}
