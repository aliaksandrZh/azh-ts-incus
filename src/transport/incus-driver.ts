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
  IPublishImageOptions,
  IUpdateInstanceOptions,
} from "../core/incus.types.ts";

export interface IncusDriver {
  listInstances(): Promise<IInstanceSummary[]>;
  inspectInstance(name: string): Promise<IInstanceInspect | null>;
  createInstance(options: IInstanceOptions): Promise<string>;
  startInstance(name: string, options: IInstanceStateOptions): Promise<void>;
  stopInstance(name: string, options: IInstanceStateOptions): Promise<void>;
  deleteInstance(name: string, options: IInstanceStateOptions): Promise<void>;
  updateInstance(name: string, options: IUpdateInstanceOptions): Promise<void>;
  listImages(): Promise<IImageSummary[]>;
  inspectImage(reference: string): Promise<IImageInspect | null>;
  buildImage(options: IBuildImageOptions): Promise<string>;
  publishImage(options: IPublishImageOptions): Promise<string>;
  deleteImage(reference: string, options: IDeleteImageOptions): Promise<void>;
  execInstance(name: string, command: readonly string[], options: IExecInstanceOptions): Promise<IExecInstanceResult>;
  pushFile(name: string, path: string, content: string | Buffer, options: IFileOptions): Promise<void>;
  readFile(name: string, path: string): Promise<Buffer | null>;
  createDirectory(name: string, path: string, options: Omit<IFileOptions, "type">): Promise<void>;
}
