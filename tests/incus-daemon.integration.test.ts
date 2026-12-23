import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIncusClient } from "../src/client/incus.factory.ts";
import type { IIncusClient } from "../src/core/incus.types.ts";

const enabled = process.env.INCUS_INTEGRATION === "1";
const project = process.env.INCUS_PROJECT ?? "default";
const image = process.env.INCUS_IMAGE ?? "images:ubuntu/24.04";
const type = process.env.INCUS_INSTANCE_TYPE === "container" ? "container" : "virtual-machine";

const createClient = (): IIncusClient => {
  if ((process.env.INCUS_MODE ?? "cli") === "cli") {
    return createIncusClient({
      mode: "cli",
      executable: process.env.INCUS_EXECUTABLE,
      remote: process.env.INCUS_REMOTE,
      project,
      timeoutMs: 210_000,
      operationWaitSeconds: 180,
    });
  }
  return createIncusClient({
    mode: "http",
    endpoint: required("INCUS_ENDPOINT"),
    project,
    certificateFile: required("INCUS_CERTIFICATE_FILE"),
    fingerprint: process.env.INCUS_FINGERPRINT ?? "",
    allowUnpinnedLoopback: process.env.INCUS_ALLOW_UNPINNED_LOOPBACK === "true",
    readTimeoutMs: 210_000,
    operationWaitSeconds: 180,
  });
};

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required when INCUS_INTEGRATION=1`);
  return value;
};

describe.skipIf(!enabled)("Incus daemon integration", () => {
  let client: IIncusClient;
  let name: string;
  let created = false;

  beforeAll(() => {
    client = createClient();
    name = `azh-ts-incus-${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  });

  afterAll(async () => {
    if (!created) return;
    const instance = await client.inspectInstance(name).catch(() => null);
    if (!instance) return;
    if (instance.status !== "Stopped") {
      await client.stopInstance(name, { timeoutSeconds: 180 }).catch(() => undefined);
    }
    await client.deleteInstance(name, { force: true, timeoutSeconds: 180 }).catch(() => undefined);
  }, 240_000);

  it("creates, starts, lists, stops and deletes an instance", async () => {
    await client.createInstance({ name, image, type });
    created = true;

    const createdInstance = await client.inspectInstance(name);
    expect(createdInstance?.status).toBe("Stopped");
    expect(createdInstance?.type).toBe(type);

    await client.startInstance(name, { timeoutSeconds: 180 });
    expect((await client.inspectInstance(name))?.status).toBe("Running");
    expect((await client.listActiveInstances()).map((instance) => instance.name)).toContain(name);

    await client.startInstance(name, { timeoutSeconds: 180 });
    await client.stopInstance(name, { timeoutSeconds: 180 });
    expect((await client.inspectInstance(name))?.status).toBe("Stopped");

    await client.stopInstance(name, { timeoutSeconds: 180 });
    await client.deleteInstance(name, { timeoutSeconds: 180 });
    expect(await client.inspectInstance(name)).toBeNull();
    created = false;
  }, 600_000);
});
