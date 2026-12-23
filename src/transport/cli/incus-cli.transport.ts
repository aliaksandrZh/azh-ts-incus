import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import type { OutgoingHttpHeaders } from "node:http";
import { IncusError } from "../../errors/incus.error.ts";
import { scopeProject } from "../../core/incus.utils.ts";
import type { IncusTransport, IncusTransportResponse, IncusTransportStreamResponse } from "../../core/incus.types.ts";

export interface IncusCliTransportOptions {
  executable: string;
  remote?: string;
  project: string;
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

interface CliResult {
  exitCode: number | null;
  stdout: Buffer;
  stderr: Buffer;
}

const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

export class IncusCliTransport implements IncusTransport {
  constructor(private readonly options: IncusCliTransportOptions) {}

  async request(
    method: string,
    path: string,
    body: string | Buffer | null = null,
    headers: OutgoingHttpHeaders = {},
  ): Promise<IncusTransportResponse> {
    const args = this.queryArgs(method, path, headers);
    let source: Readable | null = null;
    if (Buffer.isBuffer(body)) {
      args.push("--data-file", "-");
      source = Readable.from([body]);
    } else if (body !== null) {
      args.push("--data", body);
    }
    const result = await this.run(args, `${method} ${path}`, source);
    return toApiResponse(result);
  }

  async stream(
    method: string,
    path: string,
    source: Readable | null,
    headers: OutgoingHttpHeaders = {},
  ): Promise<IncusTransportStreamResponse> {
    const args = this.queryArgs(method, path, headers);
    if (source !== null) args.push("--data-file", "-");
    const result = await this.run(args, `${method} ${path}`, source);
    const response = toApiResponse(result);
    return { status: response.status, stream: Readable.from([response.body]) };
  }

  private queryArgs(method: string, path: string, headers: OutgoingHttpHeaders): string[] {
    const args = ["query", "--raw", "--request", method];
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined || value === null || Array.isArray(value)) continue;
      args.push("--header", `${name}: ${String(value)}`);
    }
    const scopedPath = scopeProject(path, this.options.project);
    const target = this.options.remote === undefined ? scopedPath : `${this.options.remote}:${scopedPath}`;
    args.push(target);
    return args;
  }

  private run(args: string[], operation: string, source: Readable | null): Promise<CliResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.options.executable, args, {
        cwd: this.options.cwd,
        env: this.options.env,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let capturedBytes = 0;
      let tooLarge = false;
      let timedOut = false;
      let sourceFailure: Error | null = null;
      let settled = false;

      const append = (target: Buffer[], chunk: Buffer): void => {
        capturedBytes += chunk.length;
        if (capturedBytes > MAX_OUTPUT_BYTES) {
          tooLarge = true;
          child.kill("SIGTERM");
          return;
        }
        target.push(chunk);
      };

      child.stdout!.on("data", (chunk: Buffer | string) => append(stdout, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      child.stderr!.on("data", (chunk: Buffer | string) => append(stderr, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      child.once("error", (cause) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new IncusError(`Could not execute Incus CLI for ${operation}: ${cause.message}`, {
          operation,
          cause,
        }));
      });
      if (source !== null) {
        source.once("error", (cause) => {
          sourceFailure = cause;
          child.kill("SIGTERM");
        });
        source.pipe(child.stdin!);
        child.stdin!.once("error", (cause) => {
          sourceFailure ??= cause;
          if (!settled) child.kill("SIGTERM");
        });
      } else {
        child.stdin!.end();
      }

      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 1_000).unref();
      }, this.options.timeoutMs);

      child.once("close", (code) => {
        clearTimeout(timeout);
        if (settled) return;
        settled = true;
        const stderrText = Buffer.concat(stderr).toString("utf8").trim();
        if (timedOut) {
          reject(new IncusError(`Incus CLI ${operation} timed out after ${this.options.timeoutMs}ms`, {
            operation,
            exitCode: code,
            stderr: stderrText,
          }));
          return;
        }
        if (tooLarge) {
          reject(new IncusError(`Incus CLI ${operation} produced more than ${MAX_OUTPUT_BYTES} bytes of output`, {
            operation,
            exitCode: code,
            stderr: stderrText,
          }));
          return;
        }
        if (sourceFailure !== null) {
          reject(new IncusError(`Incus CLI ${operation} input stream failed: ${sourceFailure.message}`, {
            operation,
            exitCode: code,
            stderr: stderrText,
            cause: sourceFailure,
          }));
          return;
        }
        resolve({ exitCode: code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
      });
    });
  }
}

function toApiResponse(result: CliResult): IncusTransportResponse {
  const stdout = result.stdout.toString("utf8").trim();
  const stderr = result.stderr.toString("utf8").trim();
  const bodyText = stdout || stderr;
  let status = result.exitCode === 0 ? 200 : 500;
  try {
    const envelope = JSON.parse(bodyText) as { type?: unknown; status_code?: unknown; error_code?: unknown };
    if (envelope.type === "async" || envelope.status_code === 100) status = 202;
    else if (typeof envelope.error_code === "number") status = envelope.error_code;
    else if (typeof envelope.status_code === "number") status = envelope.status_code;
  } catch {
    const match = /(?:HTTP\s+|status(?:\s+code)?[=: ]+)(\d{3})/i.exec(bodyText);
    if (match) status = Number(match[1]);
    else if (/not found|does not exist|no such instance/i.test(bodyText)) status = 404;
    else if (/already exists|conflict/i.test(bodyText)) status = 409;
  }
  return { status, body: result.stdout.length > 0 ? result.stdout : result.stderr };
}
