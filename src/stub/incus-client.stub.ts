import { randomBytes } from "node:crypto";
import { INCUS_ACTIVE_STATES } from "../core/incus.constant.ts";
import type {
  IBuildImageOptions,
  IDeleteImageOptions,
  IExecInstanceOptions,
  IExecInstanceResult,
  IFileOptions,
  IImageInspect,
  IImageSummary,
  IIncusClient,
  IIncusInstanceStatus,
  IInstanceInspect,
  IInstanceOptions,
  IInstanceStateOptions,
  IInstanceSummary,
  IListImagesOptions,
  IListInstancesOptions,
  IPublishImageOptions,
  IUpdateInstanceOptions,
} from "../core/incus.types.ts";
import { IncusError, IncusInstanceRunningError } from "../errors/incus.error.ts";
import { filterInstances, filterActiveInstances } from "../instances/instance.filter.ts";
import { filterImages } from "../images/image.filter.ts";

interface InstanceRecord extends IInstanceInspect {}

export class IncusClientStub implements IIncusClient {
  readonly plans: IInstanceOptions[] = [];
  readonly images = new Set<string>();
  private readonly instances = new Map<string, InstanceRecord>();
  private readonly files = new Map<string, Buffer>();
  private readonly aliases = new Map<string, string>();
  private nextExecExitCode = 0;

  seedInstance(name: string, status: IIncusInstanceStatus = "Stopped", type: "container" | "virtual-machine" = "virtual-machine"): void {
    this.instances.set(name, makeInstance(name, status, type));
  }

  failNextExec(exitCode: number): void {
    this.nextExecExitCode = exitCode;
  }

  async listInstances(options: IListInstancesOptions = {}): Promise<IInstanceSummary[]> {
    return filterInstances([...this.instances.values()], options);
  }

  async listActiveInstances(): Promise<IInstanceSummary[]> {
    return filterActiveInstances([...this.instances.values()]);
  }

  async inspectInstance(name: string): Promise<IInstanceInspect | null> {
    const instance = this.instances.get(name);
    return instance ? cloneInstance(instance) : null;
  }

  async createInstance(options: IInstanceOptions): Promise<string> {
    this.plans.push(options);
    if (this.instances.has(options.name)) throw conflict("create instance", options.name);
    const instance = makeInstance(options.name, "Stopped", options.type ?? "virtual-machine");
    instance.description = options.description ?? "";
    instance.config = {
      ...Object.fromEntries((options.env ?? []).flatMap((entry) => {
        const separator = entry.indexOf("=");
        return separator > 0 ? [[`environment.${entry.slice(0, separator)}`, entry.slice(separator + 1)]] : [];
      })),
      ...(options.config ?? {}),
    };
    instance.devices = cloneDevices(options.devices ?? {});
    instance.expandedConfig = { ...instance.config };
    instance.expandedDevices = cloneDevices(instance.devices);
    instance.profiles = [...(options.profiles ?? [])];
    instance.ephemeral = options.ephemeral ?? false;
    this.instances.set(options.name, instance);
    return options.name;
  }

  async startInstance(name: string, _options: IInstanceStateOptions = {}): Promise<void> {
    const instance = this.requireInstance(name, "start instance");
    if (instance.status === "Running") return;
    instance.status = "Running";
    instance.statusCode = 103;
  }

  async stopInstance(name: string, _options: IInstanceStateOptions = {}): Promise<void> {
    const instance = this.requireInstance(name, "stop instance");
    if (instance.status === "Stopped") return;
    instance.status = "Stopped";
    instance.statusCode = 102;
  }

  async deleteInstance(name: string, options: IInstanceStateOptions = {}): Promise<void> {
    const instance = this.requireInstance(name, "delete instance");
    if (INCUS_ACTIVE_STATES.has(instance.status) && !options.force) throw new IncusInstanceRunningError(name);
    this.instances.delete(name);
  }

  async updateInstance(name: string, options: IUpdateInstanceOptions): Promise<void> {
    const instance = this.requireInstance(name, "update instance");
    if (options.description !== undefined) instance.description = options.description;
    if (options.config !== undefined) instance.config = { ...instance.config, ...options.config };
    if (options.devices !== undefined) instance.devices = { ...instance.devices, ...cloneDevices(options.devices) };
    instance.expandedConfig = { ...instance.config };
    instance.expandedDevices = cloneDevices(instance.devices);
  }

  async attachDevices(name: string, devices: Record<string, Record<string, string>>): Promise<void> {
    return this.updateInstance(name, { devices });
  }

  async listImages(options: IListImagesOptions = {}): Promise<IImageSummary[]> {
    const images = [...this.images].map((fingerprint) => {
      const aliases = [...this.aliases.entries()].filter(([, target]) => target === fingerprint).map(([name]) => name);
      return { ...makeImage(fingerprint), aliases, references: [...aliases, fingerprint] };
    });
    return filterImages(images, options);
  }

  async inspectImage(reference: string): Promise<IImageInspect | null> {
    const fingerprint = this.images.has(reference) ? reference : this.aliases.get(reference);
    if (!fingerprint) return null;
    const aliases = [...this.aliases.entries()].filter(([, target]) => target === fingerprint).map(([name]) => name);
    return { ...makeImageInspect(fingerprint), aliases, references: [...aliases, fingerprint] };
  }

  async buildImage(options: IBuildImageOptions): Promise<string> {
    const fingerprint = randomBytes(32).toString("hex");
    this.images.add(fingerprint);
    this.aliases.set(options.tag, fingerprint);
    return fingerprint;
  }

  async publishImage(options: IPublishImageOptions): Promise<string> {
    const instance = this.requireInstance(options.instance, "publish image");
    if (INCUS_ACTIVE_STATES.has(instance.status)) {
      throw new IncusError(`Cannot publish running Incus instance '${options.instance}'; stop it first`, {
        operation: "publish image",
      });
    }
    const fingerprint = randomBytes(32).toString("hex");
    this.images.add(fingerprint);
    for (const alias of options.aliases ?? []) this.aliases.set(alias, fingerprint);
    return fingerprint;
  }

  async deleteImage(reference: string, options: IDeleteImageOptions = {}): Promise<void> {
    if (options.aliasOnly || this.aliases.has(reference)) {
      this.aliases.delete(reference);
      return;
    }
    this.images.delete(reference);
    for (const [alias, target] of this.aliases) if (target === reference) this.aliases.delete(alias);
  }

  async execInstance(name: string, _command: readonly string[], _options: IExecInstanceOptions = {}): Promise<IExecInstanceResult> {
    this.requireInstance(name, "exec instance");
    const exitCode = this.nextExecExitCode;
    this.nextExecExitCode = 0;
    if (exitCode !== 0) {
      throw new IncusError(`Incus exec '${name}' exited with code ${exitCode}`, {
        operation: "exec instance",
      });
    }
    return { exitCode };
  }

  async pushFile(name: string, path: string, content: string | Buffer, _options: IFileOptions = {}): Promise<void> {
    this.requireInstance(name, "push file to instance");
    this.files.set(`${name}:${path}`, Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(content));
  }

  async readFile(name: string, path: string): Promise<Buffer | null> {
    this.requireInstance(name, "read file from instance");
    const content = this.files.get(`${name}:${path}`);
    return content ? Buffer.from(content) : null;
  }

  async createDirectory(name: string, path: string, _options: Omit<IFileOptions, "type"> = {}): Promise<void> {
    this.requireInstance(name, "create directory in instance");
    this.files.set(`${name}:${path}`, Buffer.alloc(0));
  }

  private requireInstance(name: string, operation: string): InstanceRecord {
    const instance = this.instances.get(name);
    if (!instance) {
      throw new IncusError(`Incus ${operation} failed (HTTP 404): instance '${name}' was not found`, {
        operation,
        statusCode: 404,
      });
    }
    return instance;
  }
}

function makeInstance(name: string, status: IIncusInstanceStatus, type: "container" | "virtual-machine"): InstanceRecord {
  return {
    name,
    type,
    status,
    statusCode: status === "Running" ? 103 : 102,
    architecture: "x86_64",
    createdAt: new Date(),
    location: null,
    description: "",
    config: {},
    expandedConfig: {},
    devices: {},
    expandedDevices: {},
    profiles: ["default"],
    ephemeral: false,
  };
}

function cloneInstance(instance: InstanceRecord): InstanceRecord {
  return {
    ...instance,
    config: { ...instance.config },
    expandedConfig: { ...instance.expandedConfig },
    devices: cloneDevices(instance.devices),
    expandedDevices: cloneDevices(instance.expandedDevices),
    profiles: [...instance.profiles],
  };
}

function cloneDevices(devices: Record<string, Record<string, string>>): Record<string, Record<string, string>> {
  return Object.fromEntries(Object.entries(devices).map(([name, values]) => [name, { ...values }]));
}

function makeImage(fingerprint: string): IImageSummary {
  return {
    fingerprint,
    aliases: [],
    references: [fingerprint],
    architecture: "x86_64",
    createdAt: new Date(),
    sizeBytes: 0,
    properties: {},
    public: false,
  };
}

function makeImageInspect(fingerprint: string): IImageInspect {
  return {
    ...makeImage(fingerprint),
    filename: "",
    autoUpdate: false,
    cached: false,
    lastUsedAt: null,
  };
}

function conflict(operation: string, name: string): IncusError {
  return new IncusError(`Incus ${operation} '${name}' failed (HTTP 409): instance already exists`, {
    operation,
    statusCode: 409,
  });
}
