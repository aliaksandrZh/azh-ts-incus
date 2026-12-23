import { read } from "@aliaksandrzh/azh-ts-toolkit/validation";
import { INCUS_DEFAULTS } from "../core/incus.constant.ts";
import type { IIncusClientOptions } from "../core/incus.types.ts";
import { IncusConfigError } from "../errors/incus.error.ts";
import { IncusClient } from "./incus-client.ts";
import { IncusCliTransport } from "../transport/cli/incus-cli.transport.ts";
import { IncusApiDriver } from "../transport/incus-api.driver.ts";
import { IncusHttpTransport, loadClientCertificate } from "../transport/http/incus-http.transport.ts";

export function createIncusClient(options: IIncusClientOptions): IncusClient {
  const config = { ...options, project: options.project?.trim() };
  const project = read(config, "project").default(INCUS_DEFAULTS.project).nonEmpty().asString();
  const operationWaitSeconds = read(config, "operationWaitSeconds")
    .default(INCUS_DEFAULTS.operationWaitSeconds)
    .asNumber()
    .positive();
  const statePollIntervalMs = read(config, "statePollIntervalMs")
    .default(INCUS_DEFAULTS.statePollIntervalMs)
    .asNumber()
    .positive();

  if (!Number.isFinite(operationWaitSeconds) || !Number.isFinite(statePollIntervalMs)) {
    throw new IncusConfigError("Incus timeout values must be finite numbers");
  }

  if (options.mode === "cli") {
    const timeoutMs = read(config, "timeoutMs")
      .default(INCUS_DEFAULTS.cliTimeoutMs)
      .asNumber()
      .positive();
    if (!Number.isFinite(timeoutMs)) {
      throw new IncusConfigError("Incus timeoutMs must be a finite number");
    }

    const driver = new IncusApiDriver(
      new IncusCliTransport({
        executable: options.executable ?? "incus",
        remote: options.remote,
        project,
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        timeoutMs,
      }),
      { operationWaitSeconds, statePollIntervalMs },
    );
    return new IncusClient(driver);
  }

  const certificateFile = read(
    { certificateFile: options.certificateFile.trim() },
    "certificateFile",
  ).required().nonEmpty().asString();
  const connectTimeoutMs = read(config, "connectTimeoutMs")
    .default(INCUS_DEFAULTS.connectTimeoutMs)
    .asNumber()
    .positive();
  const readTimeoutMs = read(config, "readTimeoutMs")
    .default(INCUS_DEFAULTS.readTimeoutMs)
    .asNumber()
    .positive();

  if (!Number.isFinite(connectTimeoutMs) || !Number.isFinite(readTimeoutMs)) {
    throw new IncusConfigError("Incus timeout values must be finite numbers");
  }

  const transport = new IncusHttpTransport({
    endpoint: options.endpoint,
    project,
    certificate: loadClientCertificate(certificateFile),
    fingerprint: options.fingerprint,
    allowUnpinnedLoopback: options.allowUnpinnedLoopback ?? false,
    timeouts: { connectTimeoutMs, readTimeoutMs },
  });
  const driver = new IncusApiDriver(transport, { operationWaitSeconds, statePollIntervalMs });
  return new IncusClient(driver);
}
