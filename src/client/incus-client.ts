import { filterInstances, filterActiveInstances } from "../instances/instance.filter.ts";
import { filterImages } from "../images/image.filter.ts";
import type { IncusDriver } from "../transport/incus-driver.ts";
import type {
  IBuildImageOptions,
  IDeleteImageOptions,
  IExecInstanceOptions,
  IExecInstanceResult,
  IFileOptions,
  IImageInspect,
  IImageSummary,
  IIncusClient,
  IInstanceInspect,
  IInstanceOptions,
  IInstanceStateOptions,
  IInstanceSummary,
  IListImagesOptions,
  IListInstancesOptions,
  IPublishImageOptions,
  IUpdateInstanceOptions,
} from "../core/incus.types.ts";

export class IncusClient implements IIncusClient {
  constructor(private readonly driver: IncusDriver) {}

  async listInstances(options: IListInstancesOptions = {}): Promise<IInstanceSummary[]> {
    return filterInstances(await this.driver.listInstances(), options);
  }

  async listActiveInstances(): Promise<IInstanceSummary[]> {
    return filterActiveInstances(await this.driver.listInstances());
  }

  inspectInstance(name: string): Promise<IInstanceInspect | null> {
    return this.driver.inspectInstance(name);
  }

  createInstance(options: IInstanceOptions): Promise<string> {
    return this.driver.createInstance(options);
  }

  startInstance(name: string, options: IInstanceStateOptions = {}): Promise<void> {
    return this.driver.startInstance(name, options);
  }

  stopInstance(name: string, options: IInstanceStateOptions = {}): Promise<void> {
    return this.driver.stopInstance(name, options);
  }

  deleteInstance(name: string, options: IInstanceStateOptions = {}): Promise<void> {
    return this.driver.deleteInstance(name, options);
  }

  updateInstance(name: string, options: IUpdateInstanceOptions): Promise<void> {
    return this.driver.updateInstance(name, options);
  }

  attachDevices(name: string, devices: Record<string, Record<string, string>>): Promise<void> {
    return this.driver.updateInstance(name, { devices });
  }

  async listImages(options: IListImagesOptions = {}): Promise<IImageSummary[]> {
    return filterImages(await this.driver.listImages(), options);
  }

  inspectImage(reference: string): Promise<IImageInspect | null> {
    return this.driver.inspectImage(reference);
  }

  buildImage(options: IBuildImageOptions): Promise<string> {
    return this.driver.buildImage(options);
  }

  publishImage(options: IPublishImageOptions): Promise<string> {
    return this.driver.publishImage(options);
  }

  deleteImage(reference: string, options: IDeleteImageOptions = {}): Promise<void> {
    return this.driver.deleteImage(reference, options);
  }

  execInstance(
    name: string,
    command: readonly string[],
    options: IExecInstanceOptions = {},
  ): Promise<IExecInstanceResult> {
    return this.driver.execInstance(name, command, options);
  }

  pushFile(name: string, path: string, content: string | Buffer, options: IFileOptions = {}): Promise<void> {
    return this.driver.pushFile(name, path, content, options);
  }

  readFile(name: string, path: string): Promise<Buffer | null> {
    return this.driver.readFile(name, path);
  }

  createDirectory(name: string, path: string, options: Omit<IFileOptions, "type"> = {}): Promise<void> {
    return this.driver.createDirectory(name, path, options);
  }
}
