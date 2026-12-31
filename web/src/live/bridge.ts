import type { InputEvent } from "@syncdaw/shared";

export interface SyncStatus {
  sessionId: string;
  folder: string;
  state: "syncing" | "synced" | "paused" | "error";
  pending: number;
  message: string | null;
  conflicts: string[];
}

/** What the desktop app and the studio agent add to the page. Absent in a normal browser. */
export interface Bridge {
  kind: "desktop" | "agent";
  platform: "mac" | "windows" | "linux";
  version: string;
  /** Opens the system browser to sign in. Resolves once this app is signed in. */
  signIn(): Promise<void>;
  host: {
    /** Asks the person at the computer for permission. Resolves false if they say no. */
    start(sessionName: string): Promise<boolean>;
    stop(): Promise<void>;
    input(events: InputEvent[]): void;
    /** The person at the computer pressed "Stop hosting" outside the page. */
    onStopped(cb: () => void): () => void;
  };
  sync: {
    /** Picks a folder and keeps it matched with the session. */
    link(sessionId: string, sessionName: string): Promise<SyncStatus | null>;
    unlink(sessionId: string): Promise<void>;
    status(sessionId: string): Promise<SyncStatus | null>;
    open(sessionId: string): Promise<void>;
    /** Something changed on the server; check now rather than at the next interval. */
    poke(sessionId: string): void;
    resume(sessionId: string): Promise<void>;
    onStatus(cb: (s: SyncStatus) => void): () => void;
  };
  updates: { onReady(cb: (version: string) => void): () => void; install(): void };
  agent?: {
    token: string;
    /** Saves the current session's files, clears them off the machine, and brings in the new one's. */
    openSession(sessionId: string | null): Promise<void>;
    /** The person at the controls, so saves carry their name. */
    setActor(userId: string | null): void;
    save(): Promise<void>;
    saved(): void;
  };
}

declare global {
  interface Window {
    syncdaw?: Bridge;
  }
}
export const bridge = typeof window === "undefined" ? undefined : window.syncdaw;
