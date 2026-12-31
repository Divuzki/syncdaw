import type { InputEvent } from "@syncdaw/shared";

const isMac = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform);

/** Ctrl+Z on Windows and Cmd+Z on a Mac are the same wish, so the modifier follows the computer running the DAW. */
export function translate(code: string, hostOs: string | undefined, viewerIsMac = isMac): string {
  if (!hostOs || (hostOs === "mac") === viewerIsMac) return code;
  if (viewerIsMac) return code.replace(/^Meta/, "Control");
  return code.replace(/^Control/, "Meta");
}

/** Keeps track of held keys, so none are left stuck down on the far side. */
export class Keyboard {
  private held = new Set<string>();
  constructor(private send: (e: InputEvent) => void, private hostOs: () => string | undefined) {}
  down(e: KeyboardEvent) {
    if (!e.code || e.isComposing) return;
    const code = translate(e.code, this.hostOs());
    this.held.add(code);
    this.send({ t: "key", code, down: true });
  }
  up(e: KeyboardEvent) {
    const code = translate(e.code, this.hostOs());
    // macOS doesn't report letters released while Cmd is held, so let go of everything with it.
    if (isMac && e.code.startsWith("Meta")) return this.release();
    if (!this.held.delete(code)) return;
    this.send({ t: "key", code, down: false });
  }
  release() {
    if (this.held.size) this.send({ t: "release" });
    this.held.clear();
  }
}
