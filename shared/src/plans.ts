import type { Daw } from "./daws";

export type PlanId = "free" | "creator" | "studio";
export const PLAN_IDS = ["free", "creator", "studio"] as const;

export interface Plan {
  id: PlanId;
  name: string;
  pitch: string;
  limits: {
    /** Sessions the artist owns. Joining other people's sessions is always free. */
    sessions: number;
    /** People in one session, including the owner. */
    people: number;
    storageBytes: number;
    /** Cloud studio time per calendar month (UTC). */
    studioSeconds: number;
    /** Operating systems of the cloud studios this plan can start. */
    studioOs: Array<"linux" | "windows">;
    /** Whether DAW licenses the operator has arranged are part of the plan. */
    includedLicenses: boolean;
  };
}

const GB = 1024 ** 3;
const HOUR = 3600;

/**
 * Limits live here; prices live in Stripe (see server/scripts/stripe-setup.ts),
 * so changing a price never needs a deploy.
 */
export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    pitch: "Start a session and bring a friend.",
    limits: { sessions: 3, people: 3, storageBytes: 2 * GB, studioSeconds: 2 * HOUR, studioOs: ["linux"], includedLicenses: false },
  },
  creator: {
    id: "creator",
    name: "Creator",
    pitch: "For artists who write together every week.",
    limits: { sessions: 50, people: 6, storageBytes: 100 * GB, studioSeconds: 20 * HOUR, studioOs: ["linux", "windows"], includedLicenses: true },
  },
  studio: {
    id: "studio",
    name: "Studio",
    pitch: "For producers and rooms with a full calendar.",
    limits: { sessions: 500, people: 12, storageBytes: 500 * GB, studioSeconds: 80 * HOUR, studioOs: ["linux", "windows"], includedLicenses: true },
  },
};

export const isPlanId = (v: unknown): v is PlanId => PLAN_IDS.includes(v as PlanId);

/** The cheapest plan that can run this DAW in the cloud. */
export function planForDaw(daw: Daw): PlanId | null {
  if (!daw.cloudOs) return null;
  return PLAN_IDS.find((id) => PLANS[id].limits.studioOs.includes(daw.cloudOs!)) ?? null;
}
