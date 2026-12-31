import type { InputEvent } from "@syncdaw/shared";
import { Button, Key, Point, keyboard, mouse } from "@nut-tree-fork/nut-js";

const BUTTONS = [Button.LEFT, Button.MIDDLE, Button.RIGHT] as const;

/** Browser key positions to native keys. Positions, not letters, so shortcuts work on every layout. */
export const KEYS: Record<string, Key> = {
  ...Object.fromEntries([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => [`Key${c}`, Key[c as keyof typeof Key]])),
  ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Digit${i}`, Key[`Num${i}` as keyof typeof Key]])),
  ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Numpad${i}`, Key[`NumPad${i}` as keyof typeof Key]])),
  ...Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`F${i + 1}`, Key[`F${i + 1}` as keyof typeof Key]])),
  Enter: Key.Return, NumpadEnter: Key.Enter, Escape: Key.Escape, Backspace: Key.Backspace, Tab: Key.Tab, Space: Key.Space,
  Minus: Key.Minus, Equal: Key.Equal, BracketLeft: Key.LeftBracket, BracketRight: Key.RightBracket, Backslash: Key.Backslash,
  Semicolon: Key.Semicolon, Quote: Key.Quote, Backquote: Key.Grave, Comma: Key.Comma, Period: Key.Period, Slash: Key.Slash,
  CapsLock: Key.CapsLock, Insert: Key.Insert, Delete: Key.Delete, Home: Key.Home, End: Key.End, PageUp: Key.PageUp, PageDown: Key.PageDown,
  ArrowUp: Key.Up, ArrowDown: Key.Down, ArrowLeft: Key.Left, ArrowRight: Key.Right,
  NumpadAdd: Key.Add, NumpadSubtract: Key.Subtract, NumpadMultiply: Key.Multiply, NumpadDivide: Key.Divide, NumpadDecimal: Key.Decimal, NumLock: Key.NumLock,
  ShiftLeft: Key.LeftShift, ShiftRight: Key.RightShift, ControlLeft: Key.LeftControl, ControlRight: Key.RightControl,
  AltLeft: Key.LeftAlt, AltRight: Key.RightAlt, MetaLeft: Key.LeftSuper, MetaRight: Key.RightSuper,
};

/** Moves this computer's mouse and presses its keys, one event at a time and in order. */
export class InputInjector {
  private queue: InputEvent[] = [];
  private busy = false;
  private scroll = { x: 0, y: 0 };

  constructor(private toScreen: (x: number, y: number) => { x: number; y: number }) {
    mouse.config.autoDelayMs = 0;
    mouse.config.mouseSpeed = 100_000;
    keyboard.config.autoDelayMs = 0;
  }

  push(events: InputEvent[]) {
    for (const e of events) {
      const last = this.queue.at(-1);
      // Only the newest position matters if moves pile up.
      if (e.t === "move" && last?.t === "move") this.queue[this.queue.length - 1] = e;
      else this.queue.push(e);
    }
    if (this.queue.length > 500) this.queue.splice(0, this.queue.length - 500);
    if (!this.busy) void this.drain();
  }

  private async drain() {
    this.busy = true;
    for (let e = this.queue.shift(); e; e = this.queue.shift()) {
      try {
        await this.play(e);
      } catch (err) {
        console.warn("input failed", (err as Error).message);
      }
    }
    this.busy = false;
  }

  private at(e: { x: number; y: number }) {
    const p = this.toScreen(e.x, e.y);
    return mouse.setPosition(new Point(p.x, p.y));
  }

  private async play(e: InputEvent) {
    switch (e.t) {
      case "move":
        return void (await this.at(e));
      case "down":
        await this.at(e);
        return void (await mouse.pressButton(BUTTONS[e.b]));
      case "up":
        await this.at(e);
        return void (await mouse.releaseButton(BUTTONS[e.b]));
      case "wheel": {
        await this.at(e);
        // Browsers report pixels; a mouse wheel moves in notches of roughly 100.
        this.scroll.x += e.dx / 100;
        this.scroll.y += e.dy / 100;
        const [nx, ny] = [Math.trunc(this.scroll.x), Math.trunc(this.scroll.y)];
        this.scroll.x -= nx;
        this.scroll.y -= ny;
        if (ny) await (ny > 0 ? mouse.scrollDown(ny) : mouse.scrollUp(-ny));
        if (nx) await (nx > 0 ? mouse.scrollRight(nx) : mouse.scrollLeft(-nx));
        return;
      }
      case "key": {
        const k = KEYS[e.code];
        if (k !== undefined) await (e.down ? keyboard.pressKey(k) : keyboard.releaseKey(k));
        return;
      }
      case "text":
        return void (await keyboard.type(e.text));
    }
  }
}
