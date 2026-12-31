import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Config } from "../config";
import type { StudioMachine, StudioProvider } from "./types";

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args, { maxBuffer: 8 << 20 })).stdout.trim();

/** Linux studios as local containers: for development, tests, and running SyncDAW on your own server. */
export class DockerStudios implements StudioProvider {
  constructor(private config: Config) {}
  private name = (id: string) => `syncdaw-studio-${id}`;

  async installedDaws() {
    const prefix = this.config.STUDIO_DOCKER_IMAGE_PREFIX;
    const out = await docker("image", "ls", "--format", "{{.Repository}}").catch(() => "");
    return new Set(out.split("\n").filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length)));
  }

  async start(m: StudioMachine) {
    await docker("rm", "-f", this.name(m.studioId)).catch(() => {});
    await docker(
      "run", "-d", "--name", this.name(m.studioId),
      "--label", `syncdaw-studio=${m.studioId}`,
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "1024", "--memory", "4g", "--shm-size", "1g",
      "--add-host", "host.docker.internal:host-gateway",
      "-v", `${this.name(m.studioId)}:/home/studio`,
      "-e", `SYNCDAW_URL=${this.config.STUDIO_DOCKER_SERVER_URL ?? m.serverUrl}`,
      "-e", `SYNCDAW_TOKEN=${m.token}`,
      "-e", `SYNCDAW_DAW=${m.dawId}`,
      `${this.config.STUDIO_DOCKER_IMAGE_PREFIX}${m.dawId}`,
    );
  }
  async stop(id: string) {
    await docker("rm", "-f", this.name(id)).catch(() => {});
  }
  async destroy(id: string) {
    await this.stop(id);
    await docker("volume", "rm", "-f", this.name(id)).catch(() => {});
  }
  async running() {
    const out = await docker("ps", "--filter", "label=syncdaw-studio", "--format", '{{.Label "syncdaw-studio"}}').catch(() => "");
    return out.split("\n").filter(Boolean);
  }
}
