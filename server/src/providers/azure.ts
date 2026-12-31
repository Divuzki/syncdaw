import { ComputeManagementClient, type VirtualMachine } from "@azure/arm-compute";
import { DefaultAzureCredential } from "@azure/identity";
import type { Logger } from "pino";
import type { Config } from "../config";
import type { StudioMachine, StudioProvider } from "./types";

const TAG = "syncdaw-studio";
const status = (err: unknown) => (err as { statusCode?: number }).statusCode;
const retryable = (err: unknown) => [408, 409, 429, 500, 502, 503, 504].includes(status(err) ?? 0);

export class AzureStudios implements StudioProvider {
  private compute: Pick<ComputeManagementClient, "virtualMachines" | "galleryImages" | "galleryImageVersions">;
  private group: string;
  private installed?: { at: number; daws: Set<string> };

  constructor(private config: Config, private log: Logger, compute?: AzureStudios["compute"], private wait = 2000) {
    this.compute = compute ?? new ComputeManagementClient(new DefaultAzureCredential(), config.AZURE_SUBSCRIPTION_ID!);
    this.group = config.STUDIO_RESOURCE_GROUP!;
  }

  private name = (studioId: string) => `studio-${studioId}`;

  private async retry<T>(what: string, fn: () => PromiseLike<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (attempt >= 4 || !retryable(err)) throw err;
        this.log.warn({ err, what, attempt }, "azure call failed, trying again");
        await new Promise((r) => setTimeout(r, this.wait * 2 ** attempt * (0.75 + Math.random() / 2)));
      }
    }
  }

  async installedDaws() {
    if (this.installed && Date.now() - this.installed.at < 5 * 60_000) return this.installed.daws;
    try {
      const daws = new Set<string>();
      for await (const image of this.compute.galleryImages.listByGallery(this.group, this.config.STUDIO_GALLERY!)) {
        for await (const v of this.compute.galleryImageVersions.listByGalleryImage(this.group, this.config.STUDIO_GALLERY!, image.name!)) {
          if (v.provisioningState === "Succeeded") {
            daws.add(image.name!);
            break;
          }
        }
      }
      this.installed = { at: Date.now(), daws };
    } catch (err) {
      this.log.error({ err }, "could not list studio images");
      // Keep the last known answer so a brief Azure problem doesn't empty the DAW list.
      this.installed = { at: Date.now() - 4 * 60_000, daws: this.installed?.daws ?? new Set() };
    }
    return this.installed.daws;
  }

  async start(m: StudioMachine) {
    const name = this.name(m.studioId);
    const vms = this.compute.virtualMachines;
    const userData = Buffer.from(JSON.stringify({ serverUrl: m.serverUrl, token: m.token, dawId: m.dawId })).toString("base64");
    const existing = await vms.get(this.group, name).catch((err) => {
      if (status(err) === 404) return null;
      throw err;
    });
    if (existing?.provisioningState === "Failed") {
      // A half-made machine can't be repaired. Nothing is lost: a create that failed never ran.
      await this.retry("delete failed vm", () => vms.delete(this.group, name));
    } else if (existing) {
      await this.retry("update vm", () => vms.update(this.group, name, { userData }));
      await this.retry("start vm", () => vms.start(this.group, name));
      return;
    }
    await this.retry("create vm", () => vms.createOrUpdate(this.group, name, this.spec(m, name, userData)));
  }

  private spec(m: StudioMachine, name: string, userData: string): VirtualMachine {
    const c = this.config;
    return {
      location: c.AZURE_LOCATION!,
      tags: { [TAG]: m.studioId, daw: m.dawId },
      hardwareProfile: { vmSize: m.os === "windows" ? c.STUDIO_VM_SIZE_WINDOWS : c.STUDIO_VM_SIZE_LINUX },
      ...(c.STUDIO_HIBERNATE ? { additionalCapabilities: { hibernationEnabled: true } } : {}),
      securityProfile: { securityType: "TrustedLaunch", uefiSettings: { secureBootEnabled: true, vTpmEnabled: true } },
      storageProfile: {
        // Images are "specialized": the DAW and the studio's own user are already set up, so there is no first-boot wait.
        imageReference: { id: `/subscriptions/${c.AZURE_SUBSCRIPTION_ID}/resourceGroups/${this.group}/providers/Microsoft.Compute/galleries/${c.STUDIO_GALLERY}/images/${m.dawId}` },
        osDisk: { name: `${name}-disk`, createOption: "FromImage", deleteOption: "Delete", managedDisk: { storageAccountType: "StandardSSD_LRS" } },
      },
      networkProfile: {
        networkApiVersion: "2022-11-01",
        networkInterfaceConfigurations: [
          {
            name: `${name}-nic`,
            primary: true,
            deleteOption: "Delete",
            enableAcceleratedNetworking: true,
            ipConfigurations: [
              {
                name: "ip",
                primary: true,
                subnet: { id: c.STUDIO_SUBNET_ID! },
                // Outbound only. The subnet's security group refuses every inbound connection.
                publicIPAddressConfiguration: { name: `${name}-ip`, sku: { name: "Standard", tier: "Regional" }, deleteOption: "Delete", publicIPAllocationMethod: "Static" },
              },
            ],
          },
        ],
      },
      userData,
    };
  }

  async stop(studioId: string) {
    const name = this.name(studioId);
    const vms = this.compute.virtualMachines;
    if (this.config.STUDIO_HIBERNATE) {
      try {
        await vms.deallocate(this.group, name, { hibernate: true });
        return;
      } catch (err) {
        if (status(err) === 404) return;
        this.log.warn({ err, studioId }, "hibernate failed, shutting down instead");
      }
    }
    await this.retry("deallocate vm", () => vms.deallocate(this.group, name)).catch(ignoreMissing);
  }

  async destroy(studioId: string) {
    await this.retry("delete vm", () => this.compute.virtualMachines.delete(this.group, this.name(studioId))).catch(ignoreMissing);
  }

  async running() {
    const ids: string[] = [];
    for await (const vm of this.compute.virtualMachines.list(this.group)) {
      const id = vm.tags?.[TAG];
      if (!id) continue;
      const view = await this.compute.virtualMachines.instanceView(this.group, vm.name!).catch(() => null);
      // "Stopped" without "deallocated" still costs money, so it counts as running.
      if (view?.statuses?.some((s) => /^PowerState\/(running|starting|stopped)$/.test(s.code ?? ""))) ids.push(id);
    }
    return ids;
  }
}

const ignoreMissing = (err: unknown) => {
  if (status(err) !== 404) throw err;
};
