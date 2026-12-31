import type { StudioOs } from "@syncdaw/shared";

export interface StudioMachine {
  studioId: string;
  dawId: string;
  os: StudioOs;
  /** The studio's own credential. A new one is made on every start. */
  token: string;
  serverUrl: string;
}

/** Runs the machines behind cloud studios. */
export interface StudioProvider {
  /** DAWs there is a ready-made machine image for. */
  installedDaws(): Promise<Set<string>>;
  /** Creates the machine or wakes the existing one, with its disk as the artist left it. */
  start(m: StudioMachine): Promise<void>;
  /** Stops paying for compute. The disk stays. */
  stop(studioId: string): Promise<void>;
  /** Removes the machine and its disk for good. */
  destroy(studioId: string): Promise<void>;
  /** Studio ids whose machines are running right now, for catching strays. */
  running(): Promise<string[]>;
}
