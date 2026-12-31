import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BrowserWindow, Menu, app, dialog, globalShortcut, ipcMain, nativeTheme, screen, session, shell, systemPreferences } from "electron";
import electronUpdater from "electron-updater";
import type { SyncStatus } from "../../web/src/live/bridge";
import { createApi } from "./api";
import { ScreenHost, platform } from "./platform";
import { FolderSync, type SyncEvent } from "./sync";

const SCHEME = "syncdaw";
const STOP_KEYS = "CommandOrControl+Shift+Escape";
interface Settings {
  serverUrl?: string;
  folders: Record<string, string>;
}

export async function runDesktop() {
  if (!app.requestSingleInstanceLock()) return app.quit();
  if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient(SCHEME, process.execPath, [process.argv[1]]);
  else app.setAsDefaultProtocolClient(SCHEME);

  let win: BrowserWindow | null = null;
  let pendingSignIn: { state: string; verifier: string; done: (err?: Error) => void } | null = null;
  let launchLink = process.argv.find((a) => a.startsWith(`${SCHEME}://`)) ?? null;
  // macOS can deliver a link before the app is ready.
  app.on("open-url", (e, url) => {
    e.preventDefault();
    if (win) onLink(url);
    else launchLink = url;
  });

  await app.whenReady();
  const settingsFile = join(app.getPath("userData"), "settings.json");
  const settings: Settings = { folders: {}, ...(existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : {}) };
  const saveSettings = () => writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  const baked = join(__dirname, "server.json");
  const serverUrl = () => (process.env.SYNCDAW_URL ?? (existsSync(baked) ? (JSON.parse(readFileSync(baked, "utf8")).url as string) : "") ?? "").replace(/\/+$/, "") || settings.serverUrl || "";
  const origin = () => (serverUrl() ? new URL(serverUrl()).origin : "none:");
  const sameOrigin = (url: string) => {
    try {
      return new URL(url).origin === origin();
    } catch {
      return false;
    }
  };
  const trusted = (e: { senderFrame: { url: string } | null }) => !!e.senderFrame && sameOrigin(e.senderFrame.url);

  // ── Window ──────────────────────────────────────────────────────────────
  function open(path = "/") {
    win = new BrowserWindow({
      width: 1360,
      height: 860,
      minWidth: 420,
      minHeight: 560,
      show: false,
      title: "SyncDAW",
      titleBarStyle: platform === "mac" ? "hiddenInset" : "default",
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#18212a" : "#e9edf0",
      webPreferences: { preload: join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.once("ready-to-show", () => win?.show());
    win.on("closed", () => {
      stopHosting();
      win = null;
    });
    win.webContents.on("will-navigate", (e, url) => {
      if (url.startsWith("syncdaw-setup:")) {
        e.preventDefault();
        return connectTo(new URL(url).searchParams.get("url") ?? "");
      }
      if (sameOrigin(url)) return;
      e.preventDefault();
      if (url.startsWith("https://")) void shell.openExternal(url);
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(https|mailto):/.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("did-fail-load", (_e, code, _d, url, main) => {
      if (main && code !== -3 && sameOrigin(url)) void win?.loadFile(join(__dirname, "offline.html"), { query: { url: serverUrl() } });
    });
    if (serverUrl()) void win.loadURL(serverUrl() + path).catch(() => {});
    else void win.loadFile(join(__dirname, "setup.html"));
  }

  async function connectTo(input: string) {
    const url = input.trim().replace(/\/+$/, "");
    const ok = /^https:\/\/[^/]+$|^http:\/\/localhost(:\d+)?$/.test(url) && (await fetch(`${url}/api/info`, { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false));
    if (!ok) return void win?.loadFile(join(__dirname, "setup.html"), { query: { error: "1", url } });
    settings.serverUrl = url;
    saveSettings();
    void win?.loadURL(url);
  }

  session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(sameOrigin(wc.getURL()) && ["media", "display-capture", "clipboard-sanitized-write", "clipboard-read", "fullscreen", "keyboardLock", "notifications"].includes(permission)));

  // ── Links from the browser ──────────────────────────────────────────────
  function onLink(raw: string) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return;
    }
    win?.show();
    win?.focus();
    if (url.host === "auth" && pendingSignIn) {
      const p = pendingSignIn;
      if (url.searchParams.get("state") !== p.state) return;
      pendingSignIn = null;
      session.defaultSession
        .fetch(`${serverUrl()}/api/auth/desktop/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: url.searchParams.get("code"), verifier: p.verifier }) })
        .then((r) => p.done(r.ok ? undefined : new Error("That sign-in link has expired. Try again.")), p.done);
    } else if (url.host === "join" && /^\/[\w-]+$/.test(url.pathname)) void win?.loadURL(`${serverUrl()}/join${url.pathname}`);
    else if (url.host === "session" && /^\/[\w-]+$/.test(url.pathname)) void win?.loadURL(`${serverUrl()}/s${url.pathname}`);
  }
  app.on("second-instance", (_e, argv) => {
    const link = argv.find((a) => a.startsWith(`${SCHEME}://`));
    if (link) onLink(link);
    else win?.show();
  });

  ipcMain.on("info", (e) => (e.returnValue = trusted(e) ? { kind: "desktop", platform, version: app.getVersion() } : null));
  const handle = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, (e, ...args) => {
      if (!trusted(e)) throw new Error("not allowed");
      return fn(...args);
    });

  handle("sign-in", () => {
    pendingSignIn?.done(new Error("cancelled"));
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(16).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    return new Promise<void>((resolve, reject) => {
      pendingSignIn = { state, verifier, done: (err) => (err ? reject(err) : resolve()) };
      void shell.openExternal(`${serverUrl()}/desktop-login?challenge=${challenge}&state=${state}`);
    });
  });

  // ── Hosting: letting others see and use this computer ───────────────────
  const host = new ScreenHost();
  host.install();
  let badge: BrowserWindow | null = null;

  function stopHosting() {
    if (!host.active) return;
    host.revoke();
    globalShortcut.unregister(STOP_KEYS);
    badge?.destroy();
    badge = null;
    win?.webContents.send("host:stopped");
  }

  handle("host:start", async (sessionName: string) => {
    if (!win) return false;
    if (platform === "mac") {
      const canSee = systemPreferences.getMediaAccessStatus("screen") === "granted";
      const canControl = systemPreferences.isTrustedAccessibilityClient(true);
      if (!canSee || !canControl) {
        const missing = !canSee ? "Screen Recording" : "Accessibility";
        const { response } = await dialog.showMessageBox(win, { message: `Allow SyncDAW in ${missing}`, detail: `Open System Settings, turn on SyncDAW under Privacy & Security, ${missing}, then start hosting again.`, buttons: ["Open System Settings", "Not now"], cancelId: 1 });
        if (response === 0) void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${canSee ? "Privacy_Accessibility" : "Privacy_ScreenCapture"}`);
        return false;
      }
    }
    const displays = screen.getAllDisplays();
    const names = displays.map((d, i) => d.label || `Screen ${i + 1}`);
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      message: `Host “${String(sessionName).slice(0, 80)}” from this computer?`,
      detail: `People in the session will see and hear this screen, and editors can use its mouse and keyboard, until you stop. Close anything private first.\n\nTo stop at any time, press ${platform === "mac" ? "Cmd" : "Ctrl"}+Shift+Esc.`,
      buttons: [...(displays.length > 1 ? names.map((n) => `Share ${n}`) : ["Start hosting"]), "Cancel"],
      cancelId: displays.length,
      defaultId: 0,
    });
    const chosen = displays[response];
    if (!chosen) return false;
    host.allow(chosen);
    globalShortcut.register(STOP_KEYS, stopHosting);
    // Always on top and outside the page, so it's there even if the page isn't.
    badge = new BrowserWindow({ width: 250, height: 44, x: chosen.workArea.x + chosen.workArea.width - 266, y: chosen.workArea.y + 16, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: true, webPreferences: { sandbox: true } });
    badge.setAlwaysOnTop(true, "screen-saver");
    // Keeps the badge out of the picture everyone else sees.
    badge.setContentProtection(true);
    badge.webContents.on("will-navigate", (e) => (e.preventDefault(), stopHosting()));
    void badge.loadFile(join(__dirname, "hosting.html"));
    return true;
  });
  handle("host:stop", stopHosting);
  ipcMain.on("host:input", (e, events) => trusted(e) && host.input(events));

  // ── Project folders ─────────────────────────────────────────────────────
  const syncs = new Map<string, FolderSync>();
  const api = createApi(serverUrl(), (url, init) => session.defaultSession.fetch(url, init as never) as Promise<Response>);
  const describe = (s: FolderSync, e: SyncEvent = s.status): SyncStatus => ({ ...e, sessionId: s.sessionId, folder: s.folder });

  async function startSync(id: string, folder: string) {
    const s: FolderSync = new FolderSync(id, folder, api, (e) => win?.webContents.send("sync:changed", describe(s, e)));
    syncs.set(id, s);
    await s.start().catch(() => {});
    return s;
  }
  handle("sync:link", async (id: string, name: string) => {
    if (!win || typeof id !== "string") return null;
    const { filePaths } = await dialog.showOpenDialog(win, { title: `Choose a folder for “${name}”`, buttonLabel: "Use this folder", properties: ["openDirectory", "createDirectory"] });
    const folder = filePaths[0];
    if (!folder) return null;
    const clash = Object.entries(settings.folders).find(([sid, f]) => sid !== id && (folder === f || folder.startsWith(f + (platform === "windows" ? "\\" : "/")) || f.startsWith(folder + (platform === "windows" ? "\\" : "/"))));
    if (clash || [app.getPath("home"), app.getPath("desktop"), app.getPath("documents"), app.getPath("downloads")].includes(folder)) {
      await dialog.showMessageBox(win, { message: "Choose a different folder", detail: clash ? "That folder overlaps with one that's already linked to another session." : "Everything in the folder is shared with the session. Make a new folder just for this project." });
      return null;
    }
    await mkdir(folder, { recursive: true });
    await syncs.get(id)?.stop();
    settings.folders[id] = folder;
    saveSettings();
    return describe(await startSync(id, folder));
  });
  handle("sync:unlink", async (id: string) => {
    await syncs.get(id)?.stop();
    syncs.delete(id);
    delete settings.folders[id];
    saveSettings();
  });
  handle("sync:status", async (id: string) => {
    if (!syncs.has(id) && settings.folders[id]) return describe(await startSync(id, settings.folders[id]));
    const s = syncs.get(id);
    return s ? describe(s) : null;
  });
  handle("sync:open", async (id: string) => void (settings.folders[id] && (await shell.openPath(settings.folders[id]))));
  handle("sync:resume", (id: string) => syncs.get(id)?.resume());
  ipcMain.on("sync:poke", (e, id) => trusted(e) && syncs.get(id)?.poke());

  // ── Updates ─────────────────────────────────────────────────────────────
  if (app.isPackaged) {
    const { autoUpdater } = electronUpdater;
    autoUpdater.on("update-downloaded", (i) => win?.webContents.send("update:ready", i.version));
    autoUpdater.on("error", (err) => console.warn("update check failed", err.message));
    const check = () => void autoUpdater.checkForUpdates().catch(() => {});
    check();
    setInterval(check, 4 * 3600_000);
    ipcMain.on("update:install", (e) => trusted(e) && autoUpdater.quitAndInstall());
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(platform === "mac" ? [{ role: "appMenu" as const }] : []),
      { role: "fileMenu" },
      { role: "editMenu" },
      { label: "View", submenu: [{ role: "reload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
      { role: "windowMenu" },
      { role: "help", submenu: [{ label: "Change server address", click: () => void win?.loadFile(join(__dirname, "setup.html"), { query: { url: serverUrl() } }) }] },
    ]),
  );

  open();
  if (launchLink) onLink(launchLink);
  app.on("activate", () => (win ? win.show() : open()));
  app.on("window-all-closed", () => platform !== "mac" && app.quit());
  app.on("will-quit", () => globalShortcut.unregisterAll());
}
