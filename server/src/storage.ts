import { DefaultAzureCredential } from "@azure/identity";
import {
  BlobSASPermissions,
  BlobServiceClient,
  type ContainerClient,
  SASProtocol,
  StorageSharedKeyCredential,
  type UserDelegationKey,
  generateBlobSASQueryParameters,
} from "@azure/storage-blob";
import type { Config } from "./config";

/** Files go straight between people's machines and Blob Storage; the server only hands out short-lived links. */
export interface Storage {
  init(): Promise<void>;
  uploadUrl(key: string): Promise<string>;
  downloadUrl(key: string, filename: string): Promise<string>;
  size(key: string): Promise<number | null>;
  remove(key: string): Promise<void>;
}

const MINUTE = 60_000;

export class BlobStorage implements Storage {
  private service: BlobServiceClient;
  private container: ContainerClient;
  private key?: { value: UserDelegationKey; expires: number };

  constructor(private config: Config) {
    this.service = config.STORAGE_CONNECTION_STRING
      ? BlobServiceClient.fromConnectionString(config.STORAGE_CONNECTION_STRING)
      : new BlobServiceClient(config.STORAGE_ACCOUNT_URL!, new DefaultAzureCredential());
    this.container = this.service.getContainerClient(config.STORAGE_CONTAINER);
  }

  async init() {
    // In Azure the container and its CORS rules come from infra/. Locally we create them.
    if (!this.config.STORAGE_CONNECTION_STRING) return;
    await this.container.createIfNotExists();
    await this.service.setProperties({
      cors: [{ allowedOrigins: "*", allowedMethods: "GET,PUT,HEAD,OPTIONS", allowedHeaders: "*", exposedHeaders: "*", maxAgeInSeconds: 3600 }],
    });
  }

  private async sign(key: string, permissions: string, minutes: number, disposition?: string) {
    const blob = this.container.getBlobClient(key);
    const now = Date.now();
    const values = {
      containerName: this.config.STORAGE_CONTAINER,
      blobName: key,
      permissions: BlobSASPermissions.parse(permissions),
      startsOn: new Date(now - 5 * MINUTE),
      expiresOn: new Date(now + minutes * MINUTE),
      protocol: blob.url.startsWith("https") ? SASProtocol.Https : SASProtocol.HttpsAndHttp,
      ...(disposition ? { contentDisposition: disposition, contentType: "application/octet-stream" } : {}),
    };
    const cred = this.service.credential;
    if (cred instanceof StorageSharedKeyCredential) return `${blob.url}?${generateBlobSASQueryParameters(values, cred)}`;
    if (!this.key || this.key.expires < now + 13 * 60 * MINUTE) {
      const expires = now + 24 * 60 * MINUTE;
      this.key = { value: await this.service.getUserDelegationKey(new Date(now - 5 * MINUTE), new Date(expires)), expires };
    }
    return `${blob.url}?${generateBlobSASQueryParameters(values, this.key.value, this.service.accountName)}`;
  }

  uploadUrl(key: string) {
    // Long enough for a multi-gigabyte session over home broadband.
    return this.sign(key, "cw", 12 * 60);
  }
  downloadUrl(key: string, filename: string) {
    return this.sign(key, "r", 60, `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  }
  async size(key: string) {
    try {
      return (await this.container.getBlobClient(key).getProperties()).contentLength ?? null;
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 404) return null;
      throw err;
    }
  }
  async remove(key: string) {
    await this.container.getBlobClient(key).deleteIfExists();
  }
}
