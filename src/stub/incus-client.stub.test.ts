import { describe, expect, it } from "vitest";
import { IncusInstanceRunningError } from "../errors/incus.error.ts";
import { IncusClientStub } from "./incus-client.stub.ts";

describe("IncusClientStub", () => {
  it("simulates the stopped-create, start, stop and delete lifecycle", async () => {
    const client = new IncusClientStub();
    const name = await client.createInstance({
      name: "sandbox-a",
      image: "images:ubuntu/24.04",
      env: { FOO: "bar" },
    });

    expect((await client.inspectInstance(name))?.config["environment.FOO"]).toBe("bar");
    expect((await client.inspectInstance(name))?.status).toBe("Stopped");
    await client.startInstance(name);
    expect((await client.listActiveInstances()).map((instance) => instance.name)).toEqual([name]);
    await expect(client.deleteInstance(name)).rejects.toThrowError(IncusInstanceRunningError);
    await client.stopInstance(name);
    await client.deleteInstance(name);
    expect(await client.inspectInstance(name)).toBeNull();
  });

  it("returns Incus-shaped image fingerprints and resolves aliases", async () => {
    const client = new IncusClientStub();
    const name = await client.createInstance({ name: "base", image: "images:ubuntu/24.04" });
    const fingerprint = await client.publishImage({ instance: name, aliases: ["worker:base"] });

    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect((await client.inspectImage("worker:base"))?.fingerprint).toBe(fingerprint);
    await client.deleteImage("worker:base");
    expect(await client.inspectImage("worker:base")).toBeNull();
  });

  it("refuses to publish a running instance", async () => {
    const client = new IncusClientStub();
    await client.createInstance({ name: "base", image: "images:ubuntu/24.04" });
    await client.startInstance("base");

    await expect(client.publishImage({ instance: "base" })).rejects.toThrowError(/stop it first/);
  });
});
