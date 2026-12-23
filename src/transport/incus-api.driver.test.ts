import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IncusTransport, IncusTransportResponse, IncusTransportStreamResponse } from "../core/incus.types.ts";
import { IncusError, IncusInstanceRunningError } from "../errors/incus.error.ts";
import { IncusApiDriver } from "./incus-api.driver.ts";

interface FakeInstance {
  name: string;
  type: string;
  status: string;
  status_code: number;
  created_at: string;
  config: Record<string, string>;
  expanded_config: Record<string, string>;
  devices: Record<string, Record<string, string>>;
  expanded_devices: Record<string, Record<string, string>>;
  profiles: string[];
}

interface PendingOperation {
  apply: () => void;
  metadata: Record<string, unknown>;
  err: string | null;
}

class FakeIncusTransport implements IncusTransport {
  readonly requests: Array<{ method: string; path: string; body: string | Buffer | null; headers: unknown }> = [];
  readonly instances = new Map<string, FakeInstance>();
  readonly files = new Map<string, Buffer>();
  readonly aliases = new Map<string, string>();
  private readonly operations = new Map<string, PendingOperation>();
  private operationIndex = 0;
  private imageIndex = 0;
  uploadedArchiveBytes = 0;

  async request(
    method: string,
    path: string,
    body: string | Buffer | null = null,
    headers: object = {},
  ): Promise<IncusTransportResponse> {
    this.requests.push({ method, path, body, headers });
    const url = new URL(path, "https://incus.invalid");
    const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const json = (status: number, payload: unknown) => ({ status, body: Buffer.from(JSON.stringify(payload)) });
    const sync = (metadata: unknown) => json(200, { type: "sync", status: "Success", status_code: 200, metadata });

    if (method === "GET" && url.pathname === "/1.0/instances") {
      return sync([...this.instances.values()]);
    }
    if (method === "POST" && url.pathname === "/1.0/instances") {
      const input = JSON.parse(String(body)) as { name: string; type: string; config?: Record<string, string>; devices?: Record<string, Record<string, string>> };
      if (this.instances.has(input.name)) return json(409, { error: "already exists" });
      const instance = this.makeInstance(input.name, input.type, input.config ?? {}, input.devices ?? {});
      return this.operation(() => this.instances.set(input.name, instance));
    }
    if (segments[1] === "instances" && segments.length === 3 && method === "GET") {
      const instance = this.instances.get(segments[2]!);
      return instance ? sync(instance) : json(404, { error: "not found" });
    }
    if (segments[1] === "instances" && segments.length === 4 && segments[3] === "state" && method === "GET") {
      const instance = this.instances.get(segments[2]!);
      return instance ? sync({ status: instance.status }) : json(404, { error: "not found" });
    }
    if (segments[1] === "instances" && segments.length === 4 && segments[3] === "state" && method === "PUT") {
      const instance = this.instances.get(segments[2]!);
      if (!instance) return json(404, { error: "not found" });
      const action = (JSON.parse(String(body)) as { action: string }).action;
      return this.operation(() => {
        instance.status = action === "start" ? "Running" : "Stopped";
        instance.status_code = action === "start" ? 103 : 102;
      });
    }
    if (segments[1] === "instances" && segments.length === 3 && method === "DELETE") {
      const name = segments[2]!;
      if (!this.instances.has(name)) return json(404, { error: "not found" });
      return this.operation(() => this.instances.delete(name));
    }
    if (segments[1] === "instances" && segments.length === 3 && method === "PATCH") {
      const instance = this.instances.get(segments[2]!);
      if (!instance) return json(404, { error: "not found" });
      const update = JSON.parse(String(body)) as { config?: Record<string, string>; devices?: Record<string, Record<string, string>> };
      return this.operation(() => {
        if (update.config) instance.config = { ...instance.config, ...update.config };
        if (update.devices) instance.devices = { ...instance.devices, ...update.devices };
      });
    }
    if (segments[1] === "operations" && segments.at(-1) === "wait" && method === "GET") {
      const operation = this.operations.get(segments[2]!);
      if (!operation) return json(404, { error: "operation not found" });
      operation.apply();
      return sync({ status: "Success", err: operation.err, metadata: operation.metadata });
    }
    if (segments[1] === "images" && segments.length === 2 && method === "GET") {
      return sync([]);
    }
    if (segments[1] === "images" && segments[2] === "aliases" && method === "POST") {
      const input = JSON.parse(String(body)) as { name: string; target: string };
      this.aliases.set(input.name, input.target);
      return sync(input);
    }
    if (segments[1] === "instances" && segments.length === 4 && segments[3] === "exec" && method === "POST") {
      const input = JSON.parse(String(body)) as { command: string[] };
      if (!this.instances.has(segments[2]!)) return json(404, { error: "not found" });
      return this.operation(() => undefined, { return: input.command[0] === "false" ? 1 : 0 });
    }
    if (segments[1] === "instances" && segments[3] === "files" && method === "GET") {
      return this.files.has(`${segments[2]}:${url.searchParams.get("path")}`)
        ? { status: 200, body: this.files.get(`${segments[2]}:${url.searchParams.get("path")}`)! }
        : json(404, { error: "not found" });
    }
    if (segments[1] === "instances" && segments[3] === "files" && method === "POST") {
      this.files.set(`${segments[2]}:${url.searchParams.get("path")}`, Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
      return sync({});
    }
    if (method === "PATCH" && segments[1] === "images") return sync({});
    return json(404, { error: `No fake route: ${method} ${url.pathname}` });
  }

  async stream(
    method: string,
    path: string,
    source: Readable | null,
    _headers: object = {},
  ): Promise<IncusTransportStreamResponse> {
    this.requests.push({ method, path, body: null, headers: {} });
    if (source !== null) {
      for await (const chunk of source) {
        this.uploadedArchiveBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
      }
    }
    const fingerprint = `f${String(++this.imageIndex).padStart(63, "0")}`;
    const response = this.operation(() => undefined, { fingerprint });
    return { status: response.status, stream: Readable.from([response.body]) };
  }

  private makeInstance(
    name: string,
    type: string,
    config: Record<string, string>,
    devices: Record<string, Record<string, string>>,
  ): FakeInstance {
    return {
      name,
      type,
      status: "Stopped",
      status_code: 102,
      created_at: new Date().toISOString(),
      config: { ...config },
      expanded_config: { ...config },
      devices: structuredClone(devices),
      expanded_devices: structuredClone(devices),
      profiles: ["default"],
    };
  }

  private operation(apply: () => void, metadata: Record<string, unknown> = {}): IncusTransportResponse {
    const id = `op-${++this.operationIndex}`;
    this.operations.set(id, { apply, metadata, err: null });
    return {
      status: 202,
      body: Buffer.from(JSON.stringify({ type: "async", status_code: 100, operation: `/1.0/operations/${id}`, metadata: { id } })),
    };
  }
}

describe("IncusApiDriver", () => {
  let transport: FakeIncusTransport;
  let driver: IncusApiDriver;
  let tempDir: string;

  beforeEach(async () => {
    transport = new FakeIncusTransport();
    driver = new IncusApiDriver(transport, { operationWaitSeconds: 2, statePollIntervalMs: 1 });
    tempDir = await mkdtemp(join(tmpdir(), "incus-driver-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("creates a stopped VM using the Incus simplestreams source", async () => {
    const name = await driver.createInstance({
      name: "sandbox-a",
      image: "images:ubuntu/24.04",
      env: ["FOO=bar", "INVALID", "=ignored"],
      config: { "environment.FOO": "override", "limits.cpu": "2" },
    });

    expect(name).toBe("sandbox-a");
    expect(transport.instances.get(name)?.status).toBe("Stopped");
    const request = transport.requests.find((item) => item.method === "POST" && item.path === "/1.0/instances")!;
    expect(JSON.parse(String(request.body))).toMatchObject({
      name: "sandbox-a",
      type: "virtual-machine",
      source: {
        type: "image",
        protocol: "simplestreams",
        server: "https://images.linuxcontainers.org",
        alias: "ubuntu/24.04",
      },
      config: { "environment.FOO": "override", "limits.cpu": "2" },
    });
    expect(transport.requests.some((item) => item.method === "PUT")).toBe(false);
  });

  it("starts, lists as active, and stops idempotently", async () => {
    await driver.createInstance({ name: "sandbox-b", image: "images:ubuntu/24.04" });
    await driver.startInstance("sandbox-b", {});
    expect((await driver.inspectInstance("sandbox-b"))?.status).toBe("Running");
    expect((await driver.listInstances()).map((instance) => instance.name)).toContain("sandbox-b");
    await driver.stopInstance("sandbox-b", {});
    await driver.stopInstance("sandbox-b", {});
    expect((await driver.inspectInstance("sandbox-b"))?.status).toBe("Stopped");
  });

  it("passes force through to Incus when stopping an instance", async () => {
    await driver.createInstance({ name: "sandbox-force-stop", image: "images:ubuntu/24.04" });

    await driver.startInstance("sandbox-force-stop", {});

    await driver.stopInstance("sandbox-force-stop", { force: true, timeoutSeconds: 7 });

    const stop = transport.requests.findLast((item) => item.method === "PUT" && item.path.includes("/state"))!;
    expect(JSON.parse(String(stop.body))).toMatchObject({ action: "stop", timeout: 7, force: true });
  });

  it("rejects invalid state timeouts before making a request", async () => {
    await driver.createInstance({ name: "sandbox-invalid-timeout", image: "images:ubuntu/24.04" });
    const before = transport.requests.length;

    await expect(driver.startInstance("sandbox-invalid-timeout", { timeoutSeconds: 0 })).rejects.toThrowError(
      /must be a positive number/,
    );
    await expect(driver.startInstance("sandbox-invalid-timeout", { timeoutSeconds: 0.5 })).rejects.toThrowError(
      /must be a positive integer/,
    );
    expect(transport.requests).toHaveLength(before);
  });

  it("refuses to delete a running instance until stopped", async () => {
    await driver.createInstance({ name: "sandbox-c", image: "images:ubuntu/24.04" });
    await driver.startInstance("sandbox-c", {});
    await expect(driver.deleteInstance("sandbox-c", {})).rejects.toThrowError(IncusInstanceRunningError);
    await driver.stopInstance("sandbox-c", {});
    await driver.deleteInstance("sandbox-c", {});
    expect(await driver.inspectInstance("sandbox-c")).toBeNull();
  });

  it("merges attached devices through the instance PATCH endpoint", async () => {
    await driver.createInstance({ name: "sandbox-d", image: "images:ubuntu/24.04" });
    await driver.updateInstance("sandbox-d", {
      devices: { "docker-daemon": { type: "proxy", listen: "tcp:127.0.0.1:23751", connect: "tcp:127.0.0.1:2375", nat: "true" } },
    });
    expect((await driver.inspectInstance("sandbox-d"))?.devices["docker-daemon"]?.type).toBe("proxy");
  });

  it("uploads a packed Incus image directory and registers its alias", async () => {
    await mkdir(join(tempDir, "rootfs"));
    await writeFile(join(tempDir, "metadata.yaml"), "architecture: x86_64\ncreation_date: 1\n");
    await writeFile(join(tempDir, "rootfs", "marker"), "test");

    const fingerprint = await driver.buildImage({ contextPath: tempDir, tag: "worker:test" });

    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(transport.uploadedArchiveBytes).toBeGreaterThan(0);
    expect(transport.aliases.get("worker:test")).toBe(fingerprint);
  });

  it("rejects an invalid image directory before uploading", async () => {
    await writeFile(join(tempDir, "metadata.yaml"), "architecture: x86_64\n");
    await expect(driver.buildImage({ contextPath: tempDir, tag: "broken:test" })).rejects.toThrowError(/rootfs/);
    expect(transport.uploadedArchiveBytes).toBe(0);
  });

  it("pushes and reads a file using an encoded path query", async () => {
    await driver.createInstance({ name: "sandbox-e", image: "images:ubuntu/24.04" });
    await driver.pushFile("sandbox-e", "/etc/example file.conf", "value=1", { uid: 1000, gid: 1000, mode: "0600" });
    const content = await driver.readFile("sandbox-e", "/etc/example file.conf");
    expect(content?.toString("utf8")).toBe("value=1");
    const request = transport.requests.find((item) => item.method === "POST" && item.path.includes("/files?"))!;
    expect(request.path).toContain("path=%2Fetc%2Fexample+file.conf");
    expect(request.headers).toMatchObject({ "X-Incus-uid": "1000", "X-Incus-gid": "1000", "X-Incus-mode": "0600" });
  });

  it("returns exec exit code and rejects a non-zero command", async () => {
    await driver.createInstance({ name: "sandbox-f", image: "images:ubuntu/24.04" });
    expect(await driver.execInstance("sandbox-f", ["true"], {})).toEqual({ exitCode: 0 });
    await expect(driver.execInstance("sandbox-f", ["false"], {})).rejects.toThrowError(/exited with code 1/);
  });

  it("surfaces missing instances as 404 IncusErrors", async () => {
    await expect(driver.startInstance("missing", {})).rejects.toMatchObject({ statusCode: 404 });
  });
});
