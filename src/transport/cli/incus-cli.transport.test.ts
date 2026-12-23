import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IncusCliTransport } from "./incus-cli.transport.ts";

const RESPONSE = '{"type":"sync","status":"Success","status_code":200,"metadata":{"ok":true}}';

describe("Incus CLI transport", () => {
  let directory: string;
  let executable: string;
  let argsFile: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "incus-cli-test-"));
    executable = join(directory, "incus-fake");
    argsFile = join(directory, "args.txt");
    await writeFile(executable, `#!/bin/sh\nprintf '%s\\n' "$@" > "$ARGS_FILE"\ncat >/dev/null\nprintf '%s' '${RESPONSE}'\n`);
    await chmod(executable, 0o755);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("scopes the query path to its project without the unsupported --project flag", async () => {
    const transport = new IncusCliTransport({
      executable,
      project: "azh",
      remote: "local",
      cwd: directory,
      env: { ...process.env, ARGS_FILE: argsFile },
      timeoutMs: 2_000,
    });
    const response = await transport.request("GET", "/1.0/instances?recursion=1");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.toString("utf8")).metadata).toEqual({ ok: true });
    const args = (await readFile(argsFile, "utf8")).trim().split("\n");
    expect(args).not.toContain("--project");
    expect(args).toContain("query");
    expect(args).toContain("--raw");
    expect(args).toContain("local:/1.0/instances?recursion=1&project=azh");
  });

  it("maps the Incus async response envelope to HTTP 202", async () => {
    const asynchronous = '{"type":"async","status":"Operation created","status_code":100,"operation":"/1.0/operations/op-1","metadata":{}}';
    await writeFile(
      executable,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "$ARGS_FILE"\ncat >/dev/null\nprintf '%s' '${asynchronous}'\n`,
    );
    const transport = new IncusCliTransport({
      executable,
      project: "azh",
      env: { ...process.env, ARGS_FILE: argsFile },
      timeoutMs: 2_000,
    });

    const response = await transport.request("POST", "/1.0/instances", "{}", { "Content-Type": "application/json" });

    expect(response.status).toBe(202);
    expect(JSON.parse(response.body.toString("utf8")).operation).toBe("/1.0/operations/op-1");
  });

  it("sends raw request buffers through --data-file rather than JSON --data", async () => {
    const transport = new IncusCliTransport({
      executable,
      project: "azh",
      env: { ...process.env, ARGS_FILE: argsFile },
      timeoutMs: 2_000,
    });

    await transport.request("POST", "/1.0/instances/demo/files?path=%2Ftmp%2Fconfig", Buffer.from("{\"key\": \"value\"}\n"), {
      "Content-Type": "application/octet-stream",
    });

    const args = (await readFile(argsFile, "utf8")).trim().split("\n");
    expect(args).toContain("--data-file");
    expect(args).toContain("-");
    expect(args).not.toContain("--data");
  });

  it("streams archive bytes to incus query through --data-file -", async () => {
    const transport = new IncusCliTransport({
      executable,
      project: "default",
      env: { ...process.env, ARGS_FILE: argsFile },
      timeoutMs: 2_000,
    });
    const response = await transport.stream("POST", "/1.0/images", Readable.from([Buffer.from("image archive")]), {
      "Content-Type": "application/octet-stream",
    });
    expect(response.status).toBe(200);
    const args = (await readFile(argsFile, "utf8")).trim().split("\n");
    expect(args).toContain("--data-file");
    expect(args).toContain("-");
    expect(args).toContain("/1.0/images?project=default");
  });
});
