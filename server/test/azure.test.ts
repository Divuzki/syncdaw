import pino from "pino";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { AzureStudios } from "../src/providers/azure";

const env = {
  PUBLIC_URL: "https://syncdaw.test", DATABASE_URL: "x", APP_SECRET: "x".repeat(32), STORAGE_CONNECTION_STRING: "x",
  STUDIO_PROVIDER: "azure", AZURE_SUBSCRIPTION_ID: "sub", AZURE_LOCATION: "eastus", STUDIO_RESOURCE_GROUP: "rg", STUDIO_SUBNET_ID: "subnet", STUDIO_GALLERY: "gal",
};
const err = (statusCode: number) => Object.assign(new Error(String(statusCode)), { statusCode });
const machine = { studioId: "s1", dawId: "fl-studio", os: "windows" as const, token: "tok", serverUrl: "https://syncdaw.test" };

function fake(over: Record<string, unknown> = {}, extra: Record<string, string> = {}) {
  const calls: Array<[string, any?]> = [];
  const note = (n: string) => async (_g: string, _n: string, body?: unknown) => void calls.push([n, body]);
  const compute = { virtualMachines: { get: async () => { throw err(404); }, createOrUpdate: note("create"), update: note("update"), start: note("start"), deallocate: note("deallocate"), delete: note("delete"), ...over } };
  return { calls, az: new AzureStudios(loadConfig({ ...env, ...extra }), pino({ level: "silent" }), compute as never, 1) };
}

it("creates a machine with no way in and nothing left behind when it's deleted", async () => {
  const { az, calls } = fake();
  await az.start(machine);
  const vm = calls[0]![1];
  expect(JSON.parse(Buffer.from(vm.userData, "base64").toString())).toEqual({ serverUrl: "https://syncdaw.test", token: "tok", dawId: "fl-studio" });
  expect(vm.storageProfile.imageReference.id).toMatch(/galleries\/gal\/images\/fl-studio$/);
  expect(vm.osProfile).toBeUndefined();
  const nic = vm.networkProfile.networkInterfaceConfigurations[0];
  expect([vm.storageProfile.osDisk.deleteOption, nic.deleteOption, nic.ipConfigurations[0].publicIPAddressConfiguration.deleteOption]).toEqual(["Delete", "Delete", "Delete"]);
});
it("wakes an existing machine with a fresh token", async () => {
  const { az, calls } = fake({ get: async () => ({ provisioningState: "Succeeded" }) });
  await az.start(machine);
  expect(calls.map((c) => c[0])).toEqual(["update", "start"]);
});
it("replaces a machine that was never finished", async () => {
  const { az, calls } = fake({ get: async () => ({ provisioningState: "Failed" }) });
  await az.start(machine);
  expect(calls.map((c) => c[0])).toEqual(["delete", "create"]);
});
it("retries when Azure is busy, and gives up on real errors", async () => {
  let n = 0;
  const busy = fake({ createOrUpdate: async () => { if (++n < 3) throw err(429); } });
  await busy.az.start(machine);
  expect(n).toBe(3);
  const denied = fake({ createOrUpdate: async () => { throw err(403); } });
  await expect(denied.az.start(machine)).rejects.toThrow("403");
});
it("falls back to a shutdown when hibernate isn't possible, and shrugs at missing machines", async () => {
  const seen: unknown[] = [];
  const { az } = fake({ deallocate: async (_g: string, _n: string, o?: { hibernate?: boolean }) => { seen.push(o?.hibernate ?? false); if (o?.hibernate) throw err(400); } }, { STUDIO_HIBERNATE: "true" });
  await az.stop("s1");
  expect(seen).toEqual([true, false]);
  await fake({ delete: async () => { throw err(404); } }).az.destroy("s1");
});
it("counts a stopped but still billed machine as running", async () => {
  const states: Record<string, string> = { a: "PowerState/running", b: "PowerState/stopped", c: "PowerState/deallocated" };
  const { az } = fake({
    list: async function* () { for (const k of Object.keys(states)) yield { name: k, tags: { "syncdaw-studio": k } }; yield { name: "other" }; },
    instanceView: async (_g: string, n: string) => ({ statuses: [{ code: states[n] }] }),
  });
  expect(await az.running()).toEqual(["a", "b"]);
});
it("refuses to run with half its settings", () => {
  expect(() => loadConfig({ ...env, STUDIO_GALLERY: "" })).toThrow(/STUDIO_GALLERY/);
  expect(() => loadConfig({ ...env, NODE_ENV: "production", PUBLIC_URL: "http://x.test" })).toThrow(/https/);
});
