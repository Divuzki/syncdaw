import { desktopCapturer, session as electronSession, screen, type Display } from "electron";
import { InputInjector } from "./input";

export const platform = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux";

/** Shares exactly one screen, and only while `allowed` says so. */
export class ScreenHost {
  private display: Display | null = null;
  private injector = new InputInjector((x, y) => {
    const b = (this.display ?? screen.getPrimaryDisplay()).bounds;
    const p = { x: Math.round(b.x + x * (b.width - 1)), y: Math.round(b.y + y * (b.height - 1)) };
    // Windows wants physical pixels; macOS and Linux want the same units the display reports.
    return platform === "windows" ? screen.dipToScreenPoint(p) : p;
  });

  install() {
    electronSession.defaultSession.setDisplayMediaRequestHandler((_req, done) => {
      const display = this.display;
      if (!display) return done({});
      desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }).then(
        (sources) => {
          const video = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
          if (!video) return done({});
          done(platform === "linux" ? { video } : { video, audio: "loopback" });
        },
        () => done({}),
      );
    });
  }
  allow(display: Display) {
    this.display = display;
  }
  revoke() {
    this.display = null;
  }
  get active() {
    return this.display !== null;
  }
  input(events: unknown) {
    if (this.display && Array.isArray(events) && events.length <= 64) this.injector.push(events);
  }
}
