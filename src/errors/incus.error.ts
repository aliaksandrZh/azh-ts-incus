export interface IncusErrorOptions extends ErrorOptions {
  operation: string;
  statusCode?: number;
  exitCode?: number | null;
  stderr?: string;
}

export class IncusError extends Error {
  readonly operation: string;
  readonly statusCode: number | undefined;
  readonly exitCode: number | null | undefined;
  readonly stderr: string | undefined;

  constructor(message: string, options: IncusErrorOptions) {
    super(message, options);
    this.name = "IncusError";
    this.operation = options.operation;
    this.statusCode = options.statusCode;
    this.exitCode = options.exitCode;
    this.stderr = options.stderr;
  }
}

export class IncusConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "IncusConfigError";
  }
}

export class IncusInstanceRunningError extends IncusError {
  constructor(name: string) {
    super(`Incus delete instance '${name}' refused: stop the instance first`, {
      operation: "delete instance",
    });
    this.name = "IncusInstanceRunningError";
  }
}
