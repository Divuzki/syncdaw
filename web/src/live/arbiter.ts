import type { InputEvent, Role } from "@syncdaw/shared";

/**
 * A DAW has one mouse and one keyboard, and everyone in the session has their
 * own. The arbiter lets people work without fighting over them: whoever is
 * mid-gesture keeps control until they let go or pause for a moment, and then
 * anyone can carry on. Nobody has to ask or press a button to take turns.
 */
const HOLD_MS = 700;

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const unit = (v: unknown) => num(v) && (v as number) >= 0 && (v as number) <= 1;
const CODE = /^(Key[A-Z]|Digit\d|Numpad\w{1,10}|F([1-9]|1\d|2[0-4])|Arrow(Up|Down|Left|Right)|(Shift|Control|Alt|Meta)(Left|Right)|[A-Z][A-Za-z]{1,14})$/;

/** Input comes from other people's machines, so nothing is trusted until it's checked. */
export function parseInput(raw: unknown): InputEvent | null {
  const e = raw as Record<string, unknown> | null;
  if (!e || typeof e !== "object") return null;
  switch (e.t) {
    case "move":
      return unit(e.x) && unit(e.y) ? { t: "move", x: e.x as number, y: e.y as number } : null;
    case "down":
    case "up":
      return unit(e.x) && unit(e.y) && (e.b === 0 || e.b === 1 || e.b === 2) ? { t: e.t, b: e.b, x: e.x as number, y: e.y as number } : null;
    case "wheel":
      return unit(e.x) && unit(e.y) && num(e.dx) && num(e.dy) ? { t: "wheel", x: e.x as number, y: e.y as number, dx: clamp(e.dx as number), dy: clamp(e.dy as number) } : null;
    case "key":
      return typeof e.code === "string" && CODE.test(e.code) && typeof e.down === "boolean" ? { t: "key", code: e.code, down: e.down } : null;
    case "text":
      return typeof e.text === "string" && e.text.length > 0 && e.text.length <= 4000 ? { t: "text", text: e.text } : null;
    case "release":
      return { t: "release" };
    default:
      return null;
  }
}
const clamp = (v: number) => Math.max(-2000, Math.min(2000, v));

export class Arbiter {
  private holder: string | null = null;
  private last = 0;
  private buttons = new Set<0 | 1 | 2>();
  private keys = new Set<string>();
  private at = { x: 0.5, y: 0.5 };

  constructor(private onHolder: (id: string | null) => void = () => {}) {}

  get controller() {
    return this.holder;
  }

  /** Returns what to do on the machine: nothing, the event itself, or some releases first. */
  handle(from: string, role: Role, raw: unknown, now = Date.now()): InputEvent[] {
    if (role === "viewer") return [];
    const e = parseInput(raw);
    if (!e) return [];
    if (e.t === "release") return this.holder === from ? this.letGo() : [];
    const out: InputEvent[] = [];
    if (this.holder !== from) {
      const busy = this.holder !== null && (this.buttons.size > 0 || this.keys.size > 0 || now - this.last < HOLD_MS);
      if (busy) return [];
      // Drifting the pointer across the screen isn't taking a turn away from anyone, but a key-up or
      // button-up left over from a turn that was refused must never land in someone else's.
      if (e.t === "up" || (e.t === "key" && !e.down)) return [];
      out.push(...this.releases());
      this.holder = from;
      this.onHolder(from);
    }
    this.last = now;
    if ("x" in e) this.at = { x: e.x, y: e.y };
    if (e.t === "down") this.buttons.add(e.b);
    if (e.t === "up") this.buttons.delete(e.b);
    if (e.t === "key") e.down ? this.keys.add(e.code) : this.keys.delete(e.code);
    out.push(e);
    return out;
  }

  /** Someone left or lost their connection: don't leave their keys stuck down. */
  drop(id: string): InputEvent[] {
    return this.holder === id ? this.letGo() : [];
  }

  /** Call now and then, so a turn ends when someone simply stops. */
  tick(now = Date.now()): InputEvent[] {
    if (this.holder === null || now - this.last < 10_000) return [];
    // Ten seconds of silence with a key held means the "key up" was lost on the way.
    return this.letGo();
  }

  private letGo() {
    const out = this.releases();
    this.holder = null;
    this.onHolder(null);
    return out;
  }
  private releases(): InputEvent[] {
    const out: InputEvent[] = [...[...this.keys].map((code) => ({ t: "key", code, down: false }) as const), ...[...this.buttons].map((b) => ({ t: "up", b, ...this.at }) as const)];
    this.keys.clear();
    this.buttons.clear();
    return out;
  }
}
