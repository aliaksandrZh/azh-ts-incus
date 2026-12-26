import type { OutgoingHttpHeaders } from "node:http";
import type { Readable } from "node:stream";

export type IIncusMode = "http" | "cli";
export type IIncusInstanceType = "container" | "virtual-machine";
import type { IncusInstanceStatus } from "./incus.constant.ts";

export type IIncusInstanceStatus = typeof IncusInstanceStatus[keyof typeof IncusInstanceStatus];

export interface IInstanceSource {
  type: "image";
  alias?: string;
  fingerprint?: string;
  server?: string;
  protocol?: "simplestreams" | "lxd";
  certificate?: string;
}

export interface IInstanceOptions {
  name: string;
  image: string | IInstanceSource;
  type?: IIncusInstanceType;
  env?: Readonly<Record<string, string>>;
  config?: Record<string, string>;
  devices?: Record<string, Record<string, string>>;
  profiles?: string[];
  description?: string;
  ephemeral?: boolean;
}

export interface IInstanceSummary {
  name: string;
  type: IIncusInstanceType;
  status: IIncusInstanceStatus;
  statusCode: number | null;
  architecture: string | null;
  createdAt: Date | null;
  location: string | null;
}

export interface IInstanceInspect extends IInstanceSummary {
  description: string;
  config: Record<string, string>;
  expandedConfig: Record<string, string>;
  devices: Record<string, Record<string, string>>;
  expandedDevices: Record<string, Record<string, string>>;
  profiles: string[];
  ephemeral: boolean;
}

export type IListInstancesOptions = Partial<{
  status: IIncusInstanceStatus | readonly IIncusInstanceStatus[];
  name: RegExp;
  type: IIncusInstanceType;
}>;

export interface IInstanceStateOptions {
  timeoutSeconds?: number;
  force?: boolean;
}

export interface IUpdateInstanceOptions {
  config?: Record<string, string>;
  devices?: Record<string, Record<string, string>>;
  description?: string;
}

export interface IImageSummary {
  fingerprint: string;
  aliases: string[];
  references: string[];
  architecture: string | null;
  createdAt: Date | null;
  sizeBytes: number;
  properties: Record<string, string>;
  public: boolean;
}

export interface IImageInspect extends IImageSummary {
  filename: string;
  autoUpdate: boolean;
  cached: boolean;
  lastUsedAt: Date | null;
}

export type IListImagesOptions = Partial<{
  name: RegExp;
}>;

export interface IBuildImageOptions {
  /** Directory containing metadata.yaml and a container rootfs/ or VM rootfs.img. */
  contextPath: string;
  /** Incus image alias to add after the archive has been imported. */
  tag: string;
  public?: boolean;
  properties?: Record<string, string>;
}

export interface IPublishImageOptions {
  instance: string;
  aliases?: string[];
  public?: boolean;
  properties?: Record<string, string>;
}

export interface IDeleteImageOptions {
  force?: boolean;
  /** Remove the image alias only rather than deleting the image fingerprint. */
  aliasOnly?: boolean;
}

export interface IFileOptions {
  uid?: number;
  gid?: number;
  mode?: string;
  type?: "file" | "directory";
}

export interface IExecInstanceOptions {
  environment?: Record<string, string>;
  user?: number;
  group?: number;
}

export interface IExecInstanceResult {
  exitCode: number | null;
}

export interface IIncusClient {
  listInstances(options?: IListInstancesOptions): Promise<IInstanceSummary[]>;
  listActiveInstances(): Promise<IInstanceSummary[]>;
  inspectInstance(name: string): Promise<IInstanceInspect | null>;
  createInstance(options: IInstanceOptions): Promise<string>;
  startInstance(name: string, options?: IInstanceStateOptions): Promise<void>;
  stopInstance(name: string, options?: IInstanceStateOptions): Promise<void>;
  deleteInstance(name: string, options?: IInstanceStateOptions): Promise<void>;
  updateInstance(name: string, options: IUpdateInstanceOptions): Promise<void>;
  attachDevices(name: string, devices: Record<string, Record<string, string>>): Promise<void>;
  listImages(options?: IListImagesOptions): Promise<IImageSummary[]>;
  inspectImage(reference: string): Promise<IImageInspect | null>;
  buildImage(options: IBuildImageOptions): Promise<string>;
  publishImage(options: IPublishImageOptions): Promise<string>;
  deleteImage(reference: string, options?: IDeleteImageOptions): Promise<void>;
  execInstance(name: string, command: readonly string[], options?: IExecInstanceOptions): Promise<IExecInstanceResult>;
  pushFile(name: string, path: string, content: string | Buffer, options?: IFileOptions): Promise<void>;
  readFile(name: string, path: string): Promise<Buffer | null>;
  createDirectory(name: string, path: string, options?: Omit<IFileOptions, "type">): Promise<void>;
}

export interface IIncusHttpClientOptions {
  mode: "http";
  endpoint: string;
  project?: string;
  certificateFile: string;
  fingerprint: string;
  allowUnpinnedLoopback?: boolean;
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  operationWaitSeconds?: number;
  statePollIntervalMs?: number;
}

export interface IIncusCliClientOptions {
  mode: "cli";
  executable?: string;
  remote?: string;
  project?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  operationWaitSeconds?: number;
  statePollIntervalMs?: number;
}

export type IIncusClientOptions = IIncusHttpClientOptions | IIncusCliClientOptions;

export interface IncusTransportResponse {
  status: number;
  body: Buffer;
}

export interface IncusTransportStreamResponse {
  status: number;
  stream: Readable;
}

export interface IncusTransport {
  request(
    method: string,
    path: string,
    body?: string | Buffer | null,
    headers?: OutgoingHttpHeaders,
  ): Promise<IncusTransportResponse>;
  stream(
    method: string,
    path: string,
    source: Readable | null,
    headers?: OutgoingHttpHeaders,
  ): Promise<IncusTransportStreamResponse>;
}

export interface IncusOperationOutcome {
  status: string | null;
  err: string | null;
  fingerprint: string | null;
  metadata: Record<string, unknown>;
}

export interface IncusHttpTimeouts {
  connectTimeoutMs: number;
  readTimeoutMs: number;
}

export interface IncusHttpSettings {
  endpoint: string;
  project: string;
  certificate: { cert: string; key: string };
  fingerprint: string;
  allowUnpinnedLoopback: boolean;
  timeouts: IncusHttpTimeouts;
}

export interface IncusApiEnvelope<T> {
  type?: string;
  operation?: string;
  status?: string;
  status_code?: number;
  error?: string;
  error_code?: number;
  metadata?: T;
}
