import { spawn } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { Readable } from "node:stream";
import { INCUS_ACTIVE_STATES, INCUS_DEFAULTS, INCUS_IMAGES_SERVER, IncusInstanceStatus } from "../core/incus.constant.ts";
import type {
  IBuildImageOptions,
  IDeleteImageOptions,
  IExecInstanceOptions,
  IExecInstanceResult,
  IFileOptions,
  IImageInspect,
  IImageSummary,
  IInstanceInspect,
  IInstanceOptions,
  IInstanceStateOptions,
  IInstanceSummary,
  IIncusInstanceStatus,
  IPublishImageOptions,
  IUpdateInstanceOptions,
  IncusApiEnvelope,
  IncusOperationOutcome,
  IncusTransport,
} from "../core/incus.types.ts";
import { validate } from "@aliaksandrzh/azh-ts-toolkit/validation";
import { IncusError, IncusInstanceRunningError } from "../errors/incus.error.ts";
import type { IncusDriver } from "./incus-driver.ts";

interface IncusInstanceApiEntry {
  name?: string;
  type?: string;
  status?: string;
  status_code?: number;
  architecture?: string;
  created_at?: string;
  location?: string;
  description?: string;
  config?: Record<string, string> | null;
  expanded_config?: Record<string, string> | null;
  devices?: Record<string, Record<string, string>> | null;
  expanded_devices?: Record<string, Record<string, string>> | null;
  profiles?: string[] | null;
  ephemeral?: boolean;
}

interface IncusImageApiEntry {
  fingerprint?: string;
  aliases?: Array<{ name?: string }>;
  architecture?: string;
  created_at?: string;
  size?: number;
  properties?: Record<string, string>;
  public?: boolean;
  filename?: string;
  auto_update?: boolean;
  cached?: boolean;
  last_used_at?: string;
}

export interface IncusApiDriverOptions {
  operationWaitSeconds?: number;
  statePollIntervalMs?: number;
}

export class IncusApiDriver implements IncusDriver {
  private readonly operationWaitSeconds: number;
  private readonly statePollIntervalMs: number;

  constructor(
    private readonly transport: IncusTransport,
    options: IncusApiDriverOptions = {},
  ) {
    this.operationWaitSeconds = options.operationWaitSeconds ?? INCUS_DEFAULTS.operationWaitSeconds;
    this.statePollIntervalMs = options.statePollIntervalMs ?? INCUS_DEFAULTS.statePollIntervalMs;
  }

  async listInstances(): Promise<IInstanceSummary[]> {
    const response = await this.transport.request("GET", "/1.0/instances?recursion=1");
    const entries = parseJson<IncusInstanceApiEntry[]>(response, "list instances", [200]);
    if (!Array.isArray(entries)) {
      throw new IncusError("Incus list instances returned an unexpected response", {
        operation: "list instances",
        statusCode: response.status,
      });
    }
    return entries.map(normalizeInstance);
  }

  async inspectInstance(name: string): Promise<IInstanceInspect | null> {
    const response = await this.transport.request(
      "GET",
      `/1.0/instances/${encodeURIComponent(name)}`,
    );
    if (response.status === 404) return null;
    const entry = parseJson<IncusInstanceApiEntry>(response, `inspect instance '${name}'`, [200]);
    return normalizeInstanceInspect(entry, name);
  }

  async createInstance(options: IInstanceOptions): Promise<string> {
    const payload = {
      name: options.name,
      type: options.type ?? "virtual-machine",
      source: normalizeImageSource(options.image),
      config: { ...environmentConfig(options.env ?? []), ...(options.config ?? {}) },
      devices: options.devices ?? {},
      profiles: options.profiles,
      description: options.description,
      ephemeral: options.ephemeral,
    };
    const response = await this.transport.request("POST", "/1.0/instances", JSON.stringify(payload));
    assertStatus(response, `create instance '${options.name}'`, [200, 201, 202]);
    await awaitOperation(this.transport, response, "create instance", options.name, this.operationWaitSeconds);
    return options.name;
  }

  async startInstance(name: string, options: IInstanceStateOptions): Promise<void> {
    await this.changeState(name, "start", "Running", options.timeoutSeconds ?? 120);
  }

  async stopInstance(name: string, options: IInstanceStateOptions): Promise<void> {
    await this.changeState(name, "stop", "Stopped", options.timeoutSeconds ?? 30, options.force ?? false);
  }

  async deleteInstance(name: string, options: IInstanceStateOptions): Promise<void> {
    const instance = await this.inspectInstance(name);
    if (instance === null) throw notFound(`delete instance '${name}'`, name);
    if (INCUS_ACTIVE_STATES.has(instance.status) && !options.force) {
      throw new IncusInstanceRunningError(name);
    }
    const suffix = options.force ? "?force=1" : "";
    const response = await this.transport.request(
      "DELETE",
      `/1.0/instances/${encodeURIComponent(name)}${suffix}`,
    );
    if (response.status === 404) throw notFound(`delete instance '${name}'`, name);
    assertStatus(response, `delete instance '${name}'`, [200, 202]);
    await awaitOperation(
      this.transport,
      response,
      "delete instance",
      name,
      options.timeoutSeconds ?? this.operationWaitSeconds,
    );
  }

  async updateInstance(name: string, options: IUpdateInstanceOptions): Promise<void> {
    const response = await this.transport.request(
      "PATCH",
      `/1.0/instances/${encodeURIComponent(name)}`,
      JSON.stringify(options),
    );
    if (response.status === 404) throw notFound(`update instance '${name}'`, name);
    assertStatus(response, `update instance '${name}'`, [200, 202]);
    await awaitOperation(this.transport, response, "update instance", name, this.operationWaitSeconds);
  }

  async listImages(): Promise<IImageSummary[]> {
    const response = await this.transport.request("GET", "/1.0/images?recursion=1");
    const entries = parseJson<IncusImageApiEntry[]>(response, "list images", [200]);
    if (!Array.isArray(entries)) {
      throw new IncusError("Incus list images returned an unexpected response", {
        operation: "list images",
        statusCode: response.status,
      });
    }
    return entries.map(normalizeImage);
  }

  async inspectImage(reference: string): Promise<IImageInspect | null> {
    let fingerprint = reference;
    if (!/^[0-9a-f]{64}$/i.test(reference)) {
      const aliasResponse = await this.transport.request(
        "GET",
        `/1.0/images/aliases/${encodeURIComponent(reference)}`,
      );
      if (aliasResponse.status === 404) return null;
      const alias = parseJson<{ target?: string }>(aliasResponse, `inspect image alias '${reference}'`, [200]);
      if (!alias.target) {
        throw new IncusError(`Incus image alias '${reference}' returned no target fingerprint`, {
          operation: "inspect image",
          statusCode: aliasResponse.status,
        });
      }
      fingerprint = alias.target;
    }

    const response = await this.transport.request(
      "GET",
      `/1.0/images/${encodeURIComponent(fingerprint)}`,
    );
    if (response.status === 404) return null;
    const entry = parseJson<IncusImageApiEntry>(response, `inspect image '${reference}'`, [200]);
    return normalizeImageInspect(entry, fingerprint);
  }

  async buildImage(options: IBuildImageOptions): Promise<string> {
    const context = await stat(options.contextPath).catch((cause: unknown) => {
      throw new IncusError(`Incus image context '${options.contextPath}' cannot be accessed`, {
        operation: "import image",
        cause,
      });
    });
    if (!context.isDirectory()) {
      throw new IncusError(`Incus image context '${options.contextPath}' is not a directory`, {
        operation: "import image",
      });
    }
    await validateImageContext(options.contextPath);

    const tar = spawn("tar", ["-cf", "-", "-C", options.contextPath, "."], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderr: Buffer[] = [];
    tar.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    const tarResult = new Promise<{ code: number | null; error: Error | null }>((resolve) => {
      tar.once("error", (error) => resolve({ code: null, error }));
      tar.once("close", (code) => resolve({ code, error: null }));
    });

    const query = new URLSearchParams();
    if (options.public) query.set("public", "1");
    const path = query.size > 0 ? `/1.0/images?${query}` : "/1.0/images";
    let response;
    try {
      response = await this.transport.stream("POST", path, tar.stdout, {
        "Content-Type": "application/octet-stream",
      });
    } catch (cause) {
      tar.kill("SIGTERM");
      await tarResult;
      throw new IncusError(`Incus image import '${options.tag}' request failed`, {
        operation: "import image",
        cause,
      });
    }
    const [body, processResult] = await Promise.all([
      consumeBody(response.stream),
      tarResult,
    ]);
    const result = { status: response.status, body };
    assertStatus(result, `import image '${options.tag}'`, [200, 201, 202]);
    if (processResult.error || processResult.code !== 0) {
      throw new IncusError(
        `Could not create Incus image archive: ${processResult.error?.message ?? Buffer.concat(stderr).toString("utf8").trim()}`,
        { operation: "import image", cause: processResult.error ?? undefined },
      );
    }

    const outcome = await awaitOperation(this.transport, result, "import image", options.tag, this.operationWaitSeconds);
    if (!outcome.fingerprint) {
      throw new IncusError(`Incus image import '${options.tag}' completed without a fingerprint`, {
        operation: "import image",
        statusCode: response.status,
      });
    }
    await this.createImageAliases([options.tag], outcome.fingerprint);
    if (options.properties && Object.keys(options.properties).length > 0) {
      const update = await this.transport.request(
        "PATCH",
        `/1.0/images/${encodeURIComponent(outcome.fingerprint)}`,
        JSON.stringify({ properties: options.properties }),
      );
      assertStatus(update, `set properties on image '${options.tag}'`, [200, 202]);
      await awaitOperation(this.transport, update, "set image properties", options.tag, this.operationWaitSeconds);
    }
    return outcome.fingerprint;
  }

  async publishImage(options: IPublishImageOptions): Promise<string> {
    const instance = await this.inspectInstance(options.instance);
    if (instance === null) throw notFound("publish instance", options.instance);
    if (INCUS_ACTIVE_STATES.has(instance.status)) {
      throw new IncusError(`Cannot publish running Incus instance '${options.instance}'; stop it first`, {
        operation: "publish image",
      });
    }
    const response = await this.transport.request(
      "POST",
      "/1.0/images",
      JSON.stringify({
        source: { type: "instance", name: options.instance },
        public: options.public ?? false,
        properties: options.properties ?? {},
      }),
    );
    assertStatus(response, `publish instance '${options.instance}'`, [200, 201, 202]);
    const outcome = await awaitOperation(
      this.transport,
      response,
      "publish image",
      options.instance,
      this.operationWaitSeconds,
    );
    if (!outcome.fingerprint) {
      throw new IncusError(`Incus publish '${options.instance}' completed without a fingerprint`, {
        operation: "publish image",
        statusCode: response.status,
      });
    }
    if (options.aliases && options.aliases.length > 0) {
      await this.createImageAliases(options.aliases, outcome.fingerprint);
    }
    return outcome.fingerprint;
  }

  async deleteImage(reference: string, options: IDeleteImageOptions): Promise<void> {
    if (options.aliasOnly || !/^[0-9a-f]{64}$/i.test(reference)) {
      const alias = await this.transport.request(
        "DELETE",
        `/1.0/images/aliases/${encodeURIComponent(reference)}`,
      );
      if (alias.status === 404) return;
      assertStatus(alias, `delete image alias '${reference}'`, [200, 202]);
      await awaitOperation(this.transport, alias, "delete image alias", reference, this.operationWaitSeconds);
      return;
    }
    const suffix = options.force ? "?force=1" : "";
    const response = await this.transport.request(
      "DELETE",
      `/1.0/images/${encodeURIComponent(reference)}${suffix}`,
    );
    if (response.status === 404) return;
    assertStatus(response, `delete image '${reference}'`, [200, 202]);
    await awaitOperation(this.transport, response, "delete image", reference, this.operationWaitSeconds);
  }

  async execInstance(
    name: string,
    command: readonly string[],
    options: IExecInstanceOptions,
  ): Promise<IExecInstanceResult> {
    if (command.length === 0) {
      throw new TypeError("Incus exec requires a non-empty command array");
    }
    const response = await this.transport.request(
      "POST",
      `/1.0/instances/${encodeURIComponent(name)}/exec`,
      JSON.stringify({
        command,
        environment: options.environment ?? {},
        "wait-for-websocket": false,
        interactive: false,
        user: options.user ?? 0,
        group: options.group ?? 0,
      }),
    );
    if (response.status === 404) throw notFound("exec instance", name);
    assertStatus(response, `exec instance '${name}'`, [200, 202]);
    const outcome = await awaitOperation(this.transport, response, "exec instance", name, this.operationWaitSeconds);
    const returnValue = outcome.metadata.return;
    const exitCode = typeof returnValue === "number" ? returnValue : null;
    if (exitCode !== null && exitCode !== 0) {
      throw new IncusError(`Incus exec '${name}' exited with code ${exitCode}`, {
        operation: "exec instance",
      });
    }
    return { exitCode };
  }

  async pushFile(name: string, path: string, content: string | Buffer, options: IFileOptions): Promise<void> {
    const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
    if (options.type) headers["X-Incus-type"] = options.type;
    if (options.uid !== undefined) headers["X-Incus-uid"] = String(options.uid);
    if (options.gid !== undefined) headers["X-Incus-gid"] = String(options.gid);
    if (options.mode !== undefined) headers["X-Incus-mode"] = options.mode;
    const response = await this.transport.request(
      "POST",
      `/1.0/instances/${encodeURIComponent(name)}/files?${new URLSearchParams({ path })}`,
      Buffer.isBuffer(content) ? content : Buffer.from(content),
      headers,
    );
    if (response.status === 404) throw notFound("push file to instance", name);
    assertStatus(response, `push file '${name}:${path}'`, [200, 201, 202]);
    await awaitOperation(this.transport, response, "push file", `${name}:${path}`, this.operationWaitSeconds);
  }

  async readFile(name: string, path: string): Promise<Buffer | null> {
    const response = await this.transport.request(
      "GET",
      `/1.0/instances/${encodeURIComponent(name)}/files?${new URLSearchParams({ path })}`,
    );
    if (response.status === 404) return null;
    assertStatus(response, `read file '${name}:${path}'`, [200]);
    return response.body;
  }

  async createDirectory(
    name: string,
    path: string,
    options: Omit<IFileOptions, "type">,
  ): Promise<void> {
    const headers: Record<string, string> = { "Content-Type": "application/octet-stream", "X-Incus-type": "directory" };
    if (options.uid !== undefined) headers["X-Incus-uid"] = String(options.uid);
    if (options.gid !== undefined) headers["X-Incus-gid"] = String(options.gid);
    if (options.mode !== undefined) headers["X-Incus-mode"] = options.mode;
    const response = await this.transport.request(
      "POST",
      `/1.0/instances/${encodeURIComponent(name)}/files?${new URLSearchParams({ path })}`,
      Buffer.alloc(0),
      headers,
    );
    if (response.status === 404) throw notFound("create directory in instance", name);
    assertStatus(response, `create directory '${name}:${path}'`, [200, 201, 202]);
    await awaitOperation(this.transport, response, "create directory", `${name}:${path}`, this.operationWaitSeconds);
  }

  private async changeState(
    name: string,
    action: "start" | "stop",
    target: "Running" | "Stopped",
    timeoutSeconds: number,
    force = false,
  ): Promise<void> {
    const validatedTimeout = validate(timeoutSeconds, `Incus ${action} timeout`).asNumber().positive();
    if (!Number.isInteger(validatedTimeout)) {
      throw new RangeError(`Incus ${action} timeout must be a positive integer number of seconds`);
    }

    let instance = await this.inspectInstance(name);
    if (instance === null) throw notFound(`${action} instance`, name);
    if (instance.status === target) return;

    const inProgress = action === "start"
      ? new Set(["Starting", "Started", "Restoring", "Migrating", "Restarting"])
      : new Set(["Stopping"]);
    if (inProgress.has(instance.status)) {
      await this.waitForState(name, target, timeoutSeconds, action);
      return;
    }

    if (action === "start" && instance.status === "Stopping") {
      await this.waitForState(name, "Stopped", timeoutSeconds, action);
    } else if (action === "stop" && ["Starting", "Started", "Restoring", "Migrating", "Restarting"].includes(instance.status)) {
      await this.waitForState(name, "Running", timeoutSeconds, action);
    }

    const payload: { action: string; timeout: number; force?: boolean } = { action, timeout: timeoutSeconds };
    if (force) payload.force = true;
    const response = await this.transport.request(
      "PUT",
      `/1.0/instances/${encodeURIComponent(name)}/state`,
      JSON.stringify(payload),
    );
    if (response.status < 200 || response.status >= 300) {
      if (await this.settleIfInProgress(name, action, target, timeoutSeconds)) return;
      assertStatus(response, `${action} instance '${name}'`, [200, 202]);
    }

    try {
      await awaitOperation(this.transport, response, `${action} instance`, name, timeoutSeconds);
    } catch (error) {
      if (await this.settleIfInProgress(name, action, target, timeoutSeconds)) return;
      throw error;
    }
    await this.waitForState(name, target, timeoutSeconds, action);
  }

  private async settleIfInProgress(
    name: string,
    action: "start" | "stop",
    target: "Running" | "Stopped",
    timeoutSeconds: number,
  ): Promise<boolean> {
    const instance = await this.inspectInstance(name);
    if (instance === null) return false;
    if (instance.status === target) return true;
    const inProgress = action === "start"
      ? ["Starting", "Started", "Restoring", "Migrating", "Restarting"]
      : ["Stopping"];
    if (!inProgress.includes(instance.status)) return false;
    await this.waitForState(name, target, timeoutSeconds, action);
    return true;
  }

  private async waitForState(
    name: string,
    target: "Running" | "Stopped",
    timeoutSeconds: number,
    operation: string,
  ): Promise<void> {
    const deadline = Date.now() + timeoutSeconds * 1_000;
    for (;;) {
      const instance = await this.inspectInstance(name);
      if (instance === null) throw notFound(`${operation} instance`, name);
      if (instance.status === target) return;
      if (instance.status === "Error") {
        throw new IncusError(`Incus ${operation} '${name}' entered the Error state`, {
          operation: `${operation} instance`,
        });
      }
      if (Date.now() >= deadline) {
        throw new IncusError(`Incus ${operation} '${name}' timed out waiting for '${target}'`, {
          operation: `${operation} instance`,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, this.statePollIntervalMs));
    }
  }

  private async createImageAliases(aliases: readonly string[], fingerprint: string): Promise<void> {
    for (const name of aliases) {
      const response = await this.transport.request(
        "POST",
        "/1.0/images/aliases",
        JSON.stringify({ name, target: fingerprint }),
      );
      assertStatus(response, `create image alias '${name}'`, [200, 201]);
    }
  }
}


function environmentConfig(entries: readonly string[]): Record<string, string> {
  const config: Record<string, string> = {};
  for (const entry of entries) {
    const separator = entry.indexOf("=");
    if (separator <= 0) continue;
    config[`environment.${entry.slice(0, separator)}`] = entry.slice(separator + 1);
  }
  return config;
}

export function normalizeImageSource(image: IInstanceOptions["image"]): Record<string, string> {
  if (typeof image !== "string") {
    if (!image.alias && !image.fingerprint) {
      throw new TypeError("Incus image source requires an alias or fingerprint");
    }
    return image as unknown as Record<string, string>;
  }
  if (image.startsWith("images:")) {
    return {
      type: "image",
      protocol: "simplestreams",
      server: INCUS_IMAGES_SERVER,
      alias: image.slice("images:".length),
    };
  }
  if (/^[0-9a-f]{64}$/i.test(image)) return { type: "image", fingerprint: image };
  return { type: "image", alias: image };
}

async function validateImageContext(contextPath: string): Promise<void> {
  await access(`${contextPath}/metadata.yaml`, fsConstants.R_OK).catch((cause: unknown) => {
    throw new IncusError(`Incus image context '${contextPath}' must contain a readable metadata.yaml`, {
      operation: "import image",
      cause,
    });
  });
  const [rootfsDirectory, rootfsImage] = await Promise.all([
    stat(`${contextPath}/rootfs`).then((value) => value.isDirectory()).catch(() => false),
    stat(`${contextPath}/rootfs.img`).then((value) => value.isFile()).catch(() => false),
  ]);
  if (!rootfsDirectory && !rootfsImage) {
    throw new IncusError(`Incus image context '${contextPath}' must contain rootfs/ or rootfs.img`, {
      operation: "import image",
    });
  }
}

async function awaitOperation(
  transport: IncusTransport,
  response: { status: number; body: Buffer },
  operation: string,
  subject: string,
  timeoutSeconds: number,
): Promise<IncusOperationOutcome> {
  if (response.status !== 202) {
    return { status: "Success", err: null, fingerprint: null, metadata: {} };
  }
  assertStatus(response, `${operation} '${subject}'`, [202]);
  let accepted: IncusApiEnvelope<unknown>;
  try {
    accepted = JSON.parse(response.body.toString("utf8")) as IncusApiEnvelope<unknown>;
  } catch (cause) {
    throw new IncusError(`Incus ${operation} '${subject}' returned invalid operation JSON`, {
      operation,
      statusCode: response.status,
      cause,
    });
  }
  const operationPath = accepted.operation;
  if (typeof operationPath !== "string" || operationPath.length === 0) {
    throw new IncusError(`Incus ${operation} '${subject}' answered 202 without an operation URL`, {
      operation,
      statusCode: response.status,
    });
  }
  const operationUrl = new URL(operationPath, "https://incus.invalid");
  operationUrl.pathname = `${operationUrl.pathname.replace(/\/+$/, "")}/wait`;
  operationUrl.searchParams.set("timeout", String(timeoutSeconds));
  const wait = await transport.request("GET", `${operationUrl.pathname}${operationUrl.search}`);
  assertStatus(wait, `wait for ${operation} '${subject}'`, [200]);
  let document: IncusApiEnvelope<Record<string, unknown>>;
  try {
    document = JSON.parse(wait.body.toString("utf8")) as IncusApiEnvelope<Record<string, unknown>>;
  } catch (cause) {
    throw new IncusError(`Incus wait for ${operation} returned invalid JSON`, {
      operation,
      statusCode: wait.status,
      cause,
    });
  }
  const metadata = document.metadata ?? {};
  const status = typeof metadata.status === "string" ? metadata.status : null;
  const err = typeof metadata.err === "string" && metadata.err.length > 0 ? metadata.err : null;
  const operationMetadata = metadata.metadata && typeof metadata.metadata === "object"
    ? metadata.metadata as Record<string, unknown>
    : {};
  const fingerprint = typeof operationMetadata.fingerprint === "string"
    ? operationMetadata.fingerprint
    : typeof metadata.fingerprint === "string"
      ? metadata.fingerprint
      : null;
  if (status !== "Success") {
    throw new IncusError(`Incus ${operation} '${subject}' ended ${status ?? "in an unknown state"}: ${err ?? "no error detail"}`, {
      operation,
    });
  }
  return { status, err, fingerprint, metadata: operationMetadata };
}

async function consumeBody(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function parseJson<T>(response: { status: number; body: Buffer }, operation: string, allowed: number[]): T {
  assertStatus(response, operation, allowed);
  try {
    const envelope = JSON.parse(response.body.toString("utf8")) as IncusApiEnvelope<T>;
    if (envelope && typeof envelope === "object" && "metadata" in envelope) return envelope.metadata as T;
    return envelope as T;
  } catch (cause) {
    throw new IncusError(`Incus ${operation} returned invalid JSON`, {
      operation,
      statusCode: response.status,
      cause,
    });
  }
}

function assertStatus(response: { status: number; body: Buffer }, operation: string, allowed: number[]): void {
  if (allowed.includes(response.status)) return;
  const detail = jsonMessage(response.body);
  throw new IncusError(`Incus ${operation} failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}`, {
    operation,
    statusCode: response.status,
  });
}

function jsonMessage(body: Buffer): string {
  const text = body.toString("utf8").trim();
  if (!text) return "";
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // The daemon can return plain text for lower-level failures.
  }
  return text;
}

function isInstanceStatus(value: string | undefined): value is IIncusInstanceStatus {
  return value !== undefined && Object.values(IncusInstanceStatus).includes(value as IIncusInstanceStatus);
}

function normalizeInstance(entry: IncusInstanceApiEntry): IInstanceSummary {
  return {
    name: entry.name ?? "",
    type: entry.type === "container" ? "container" : "virtual-machine",
    status: isInstanceStatus(entry.status) ? entry.status : IncusInstanceStatus.UNKNOWN,
    statusCode: typeof entry.status_code === "number" ? entry.status_code : null,
    architecture: entry.architecture ?? null,
    createdAt: parseDate(entry.created_at),
    location: entry.location ?? null,
  };
}

function normalizeInstanceInspect(entry: IncusInstanceApiEntry, fallbackName: string): IInstanceInspect {
  return {
    ...normalizeInstance({ ...entry, name: entry.name ?? fallbackName }),
    description: entry.description ?? "",
    config: entry.config ?? {},
    expandedConfig: entry.expanded_config ?? {},
    devices: entry.devices ?? {},
    expandedDevices: entry.expanded_devices ?? {},
    profiles: entry.profiles ?? [],
    ephemeral: entry.ephemeral ?? false,
  };
}

function normalizeImage(entry: IncusImageApiEntry): IImageSummary {
  const aliases = (entry.aliases ?? [])
    .map((alias) => alias.name)
    .filter((name): name is string => typeof name === "string" && name.length > 0);
  const fingerprint = entry.fingerprint ?? "";
  return {
    fingerprint,
    aliases,
    references: [...new Set([...aliases, fingerprint].filter(Boolean))],
    architecture: entry.architecture ?? null,
    createdAt: parseDate(entry.created_at),
    sizeBytes: entry.size ?? 0,
    properties: entry.properties ?? {},
    public: entry.public ?? false,
  };
}

function normalizeImageInspect(entry: IncusImageApiEntry, fallbackFingerprint: string): IImageInspect {
  return {
    ...normalizeImage(entry),
    fingerprint: entry.fingerprint ?? fallbackFingerprint,
    filename: entry.filename ?? "",
    autoUpdate: entry.auto_update ?? false,
    cached: entry.cached ?? false,
    lastUsedAt: parseDate(entry.last_used_at),
  };
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp);
}

function notFound(operation: string, name: string): IncusError {
  return new IncusError(`Incus ${operation} failed (HTTP 404): instance '${name}' was not found`, {
    operation,
    statusCode: 404,
  });
}
