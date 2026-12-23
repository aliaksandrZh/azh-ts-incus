import { INCUS_DEFAULTS } from "../core/incus.constant.ts";
import type { IIncusClientOptions } from "../core/incus.types.ts";
import { IncusConfigError } from "../errors/incus.error.ts";
import { IncusClient } from "./incus-client.ts";
import { IncusCliTransport } from "../transport/cli/incus-cli.transport.ts";
import { IncusApiDriver } from "../transport/incus-api.driver.ts";
import { IncusHttpTransport, loadClientCertificate } from "../transport/http/incus-http.transport.ts";

export function createIncusClient(options: IIncusClientOptions): IncusClient {
  const project = options.project ?? INCUS_DEFAULTS.project;
  if (!project.trim()) throw new IncusConfigError("Incus project cannot be empty");

  if (options.mode === "cli") {
    const driver = new IncusApiDriver(
      new IncusCliTransport({
        executable: options.executable ?? "incus",
        remote: options.remote,
        project,
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        timeoutMs: positive(options.timeoutMs, INCUS_DEFAULTS.cliTimeoutMs, "timeoutMs"),
      }),
      {
        operationWaitSeconds: positive(options.operationWaitSeconds, INCUS_DEFAULTS.operationWaitSeconds, "operationWaitSeconds"),
        statePollIntervalMs: positive(options.statePollIntervalMs, INCUS_DEFAULTS.statePollIntervalMs, "statePollIntervalMs"),
      },
    );
    return new IncusClient(driver);
  }

  const certificateFile = options.certificateFile.trim();
  if (!certificateFile) throw new IncusConfigError("Incus client certificate file is required");
  const transport = new IncusHttpTransport({
    endpoint: options.endpoint,
    project,
    certificate: loadClientCertificate(certificateFile),
    fingerprint: options.fingerprint,
    allowUnpinnedLoopback: options.allowUnpinnedLoopback ?? false,
    timeouts: {
      connectTimeoutMs: positive(options.connectTimeoutMs, INCUS_DEFAULTS.connectTimeoutMs, "connectTimeoutMs"),
      readTimeoutMs: positive(options.readTimeoutMs, INCUS_DEFAULTS.readTimeoutMs, "readTimeoutMs"),
    },
  });
  const driver = new IncusApiDriver(transport, {
    operationWaitSeconds: positive(options.operationWaitSeconds, INCUS_DEFAULTS.operationWaitSeconds, "operationWaitSeconds"),
    statePollIntervalMs: positive(options.statePollIntervalMs, INCUS_DEFAULTS.statePollIntervalMs, "statePollIntervalMs"),
  });
  return new IncusClient(driver);
}

function positive(value: number | undefined, fallback: number, name: string): number {
  const result = value ?? fallback;
  if (!Number.isFinite(result) || result <= 0) {
    throw new IncusConfigError(`Incus ${name} must be a positive number`);
  }
  return result;
}
