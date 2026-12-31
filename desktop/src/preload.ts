import type { Bridge } from "../../web/src/live/bridge";
import { contextBridge, ipcRenderer } from "electron";

const info = ipcRenderer.sendSync("info") as { kind: "desktop" | "agent"; platform: Bridge["platform"]; version: string; token?: string } | null;

const listen = <T>(channel: string) => (cb: (v: T) => void) => {
  const fn = (_e: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => void ipcRenderer.removeListener(channel, fn);
};
const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

// `info` is null for any page that isn't SyncDAW, which then gets nothing at all.
if (info) {
  const api: Bridge = {
    kind: info.kind,
    platform: info.platform,
    version: info.version,
    signIn: call("sign-in") as Bridge["signIn"],
    host: {
      start: call("host:start") as Bridge["host"]["start"],
      stop: call("host:stop") as Bridge["host"]["stop"],
      input: (events) => ipcRenderer.send("host:input", events),
      onStopped: listen<void>("host:stopped"),
    },
    sync: {
      link: call("sync:link") as Bridge["sync"]["link"],
      unlink: call("sync:unlink") as Bridge["sync"]["unlink"],
      status: call("sync:status") as Bridge["sync"]["status"],
      open: call("sync:open") as Bridge["sync"]["open"],
      resume: call("sync:resume") as Bridge["sync"]["resume"],
      poke: (id) => ipcRenderer.send("sync:poke", id),
      onStatus: listen("sync:changed"),
    },
    updates: { onReady: listen("update:ready"), install: () => ipcRenderer.send("update:install") },
    ...(info.token
      ? {
          agent: {
            token: info.token,
            openSession: call("agent:open") as NonNullable<Bridge["agent"]>["openSession"],
            setActor: (id: string | null) => ipcRenderer.send("agent:actor", id),
            save: call("agent:save") as NonNullable<Bridge["agent"]>["save"],
          },
        }
      : {}),
  };
  contextBridge.exposeInMainWorld("syncdaw", api);
}
