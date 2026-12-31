import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const AZURITE_PORT = 10_100;
let azurite: ChildProcess | undefined;
let dir: string;

/** Starts the Blob Storage emulator. Postgres comes from TEST_DATABASE_URL. */
export async function setup() {
  dir = mkdtempSync(join(tmpdir(), "syncdaw-azurite-"));
  const bin = createRequire(import.meta.url).resolve("azurite/dist/src/blob/main.js");
  azurite = spawn(process.execPath, [bin, "--blobPort", String(AZURITE_PORT), "--location", dir, "--silent", "--skipApiVersionCheck", "--loose"], { stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    const up = await new Promise<boolean>((resolve) => {
      const s = connect(AZURITE_PORT, "127.0.0.1", () => (s.end(), resolve(true)));
      s.on("error", () => resolve(false));
    });
    if (up) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Azurite didn't start");
}
export function teardown() {
  azurite?.kill();
  rmSync(dir, { recursive: true, force: true });
}
