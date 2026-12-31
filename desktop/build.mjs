import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const agent = process.argv.includes("--agent");
rmSync("dist", { recursive: true, force: true });
const common = { bundle: true, platform: "node", target: "node22", format: "cjs", outExtension: { ".js": ".cjs" }, alias: { "@syncdaw/shared": "../shared/src/index.ts" }, external: ["electron", "@nut-tree-fork/nut-js", "electron-updater"], outdir: "dist", logLevel: "warning" };
await build({ ...common, entryPoints: ["src/main.ts"] });
await build({ ...common, entryPoints: ["src/preload.ts"] });
cpSync("static", "dist", { recursive: true });
// Baked into installers so artists never see an address box.
if (process.env.SYNCDAW_URL) writeFileSync("dist/server.json", JSON.stringify({ url: process.env.SYNCDAW_URL }));

if (agent) {
  // Studios need only the bundle and two native packages, installed on the machine itself.
  const { createRequire } = await import("node:module");
  const { readFileSync } = await import("node:fs");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const electron = JSON.parse(readFileSync(createRequire(import.meta.url).resolve("electron/package.json"), "utf8")).version;
  rmSync("release/agent", { recursive: true, force: true });
  mkdirSync("release/agent", { recursive: true });
  cpSync("dist", "release/agent/dist", { recursive: true });
  rmSync("release/agent/dist/server.json", { force: true });
  writeFileSync("release/agent/package.json", JSON.stringify({ name: "syncdaw-studio-agent", version: pkg.version, private: true, main: "dist/main.cjs", dependencies: { electron, "@nut-tree-fork/nut-js": pkg.dependencies["@nut-tree-fork/nut-js"], "electron-updater": pkg.dependencies["electron-updater"] } }, null, 2));
  execFileSync("tar", ["-czf", "release/studio-agent.tgz", "-C", "release/agent", "."]);
}
