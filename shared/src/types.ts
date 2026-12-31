import type { PlanId } from "./plans";

export type Role = "owner" | "editor" | "viewer";
export const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

export interface Me {
  id: string;
  email: string;
  name: string;
  color: string;
  plan: PlanId;
  isAdmin: boolean;
  hasPasskey: boolean;
  usage: { studioSeconds: number; storageBytes: number; sessions: number };
}

export interface Member {
  userId: string;
  name: string;
  color: string;
  role: Role;
}

export type StudioState = "off" | "starting" | "ready" | "stopping" | "failed";

export interface StudioInfo {
  id: string;
  dawId: string;
  state: StudioState;
  detail: string | null;
  /** The session this studio is open in, if any. */
  sessionId: string | null;
  startedAt: string | null;
}

export interface SessionSummary {
  id: string;
  name: string;
  dawId: string;
  host: "cloud" | "own";
  role: Role;
  ownerId: string;
  updatedAt: string;
  members: Member[];
  studioState: StudioState | null;
  recentVersions: Array<{ userId: string | null; at: string }>;
}

export interface SessionDetail extends SessionSummary {
  createdAt: string;
  licenseMode: "included" | "own";
  peopleLimit: number;
  studio: StudioInfo | null;
}

export interface FileInfo {
  id: string;
  path: string;
  version: number;
  versionId: string;
  size: number;
  sha256: string;
  updatedAt: string;
  updatedBy: string | null;
  lockedBy: string | null;
}

export interface FileVersion {
  id: string;
  number: number;
  size: number;
  sha256: string;
  createdAt: string;
  createdBy: string | null;
  note: string | null;
}

export interface Snapshot {
  id: string;
  number: number;
  name: string;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
  fileCount: number;
}

export interface ActivityItem {
  id: string;
  type: string;
  userId: string | null;
  at: string;
  data: Record<string, unknown>;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  userId: string | null;
  name: string;
  body: string;
  at: string;
}

export interface Participant {
  /** Connection id. One person with two tabs is two participants. */
  id: string;
  userId: string | null;
  name: string;
  color: string;
  role: Role;
  kind: "person" | "studio";
  mic: boolean;
  /** True when this participant is streaming the DAW. */
  hosting: boolean;
  /** The hosting computer's system, so shortcuts can be translated (Ctrl and Cmd). */
  os?: "mac" | "windows" | "linux";
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface JoinResult {
  self: Participant;
  participants: Participant[];
  iceServers: IceServer[];
}

/** Messages sent to the machine running the DAW, over a WebRTC data channel. */
export type InputEvent =
  | { t: "move"; x: number; y: number }
  | { t: "down" | "up"; b: 0 | 1 | 2; x: number; y: number }
  | { t: "wheel"; dx: number; dy: number; x: number; y: number }
  | { t: "key"; code: string; down: boolean }
  | { t: "text"; text: string }
  | { t: "release" };

export interface PlanPrice {
  plan: PlanId;
  amount: number;
  currency: string;
  interval: "month" | "year";
}

export interface ServerInfo {
  google: boolean;
  billing: boolean;
  studios: boolean;
  /** Where to get the desktop app. */
  downloadUrl: string | null;
  supportEmail: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
}

/** Colours people get, like tracks in an arrangement. Each passes 3:1 on both themes. */
export const TRACK_COLORS = ["#D9552B", "#0E8F8A", "#7A5AE0", "#B07A00", "#CF3F78", "#3E8E41", "#2C7BD1", "#9A5B34"] as const;
