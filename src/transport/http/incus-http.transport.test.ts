import { createHash, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IncusConfigError } from "../../errors/incus.error.ts";
import {
  IncusHttpTransport,
  fingerprintRequired,
  isLoopbackEndpoint,
  loadClientCertificate,
  scopeProject,
  serverCertAccepted,
} from "./incus-http.transport.ts";

interface TestServer {
  port: number;
  fingerprint: string;
  received: Buffer[];
  close(): Promise<void>;
}

async function createServer(key: Buffer, cert: Buffer): Promise<TestServer> {
  const received: Buffer[] = [];
  const server = tls.createServer({ key, cert, requestCert: true, rejectUnauthorized: false }, (socket) => {
    let answered = false;
    socket.on("data", (chunk: Buffer) => {
      received.push(chunk);
      if (!answered && Buffer.concat(received).includes(Buffer.from("\r\n\r\n"))) {
        answered = true;
        socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("TLS test server has no TCP address");
  const fingerprint = createHash("sha256").update(new X509Certificate(cert).raw).digest("hex");
  return {
    port: address.port,
    fingerprint,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Incus HTTP transport security", () => {
  let directory: string;
  let bundlePath: string;
  let server: TestServer;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "incus-http-tls-"));
    const keyPath = join(directory, "client.key");
    const certPath = join(directory, "client.crt");
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-keyout", keyPath,
      "-out", certPath, "-days", "1", "-nodes", "-subj", "/CN=incus-test",
    ]);
    const cert = readFileSync(certPath);
    const key = readFileSync(keyPath);
    bundlePath = join(directory, "client.pem");
    writeFileSync(bundlePath, Buffer.concat([cert, Buffer.from("\n"), key]));
    server = await createServer(key, cert);
  });

  afterEach(async () => {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const transport = (fingerprint: string, allowUnpinnedLoopback = false): IncusHttpTransport =>
    new IncusHttpTransport({
      endpoint: `https://127.0.0.1:${server.port}`,
      project: "azh",
      certificate: loadClientCertificate(bundlePath),
      fingerprint,
      allowUnpinnedLoopback,
      timeouts: { connectTimeoutMs: 2_000, readTimeoutMs: 5_000 },
    });

  it("verifies the server certificate during the handshake and scopes the project", async () => {
    const response = await transport(server.fingerprint).request("POST", "/1.0/instances", "{\"name\":\"probe\"}");
    expect(response.status).toBe(200);
    expect(response.body.toString("utf8")).toBe("{}");
    expect(Buffer.concat(server.received).toString("utf8")).toContain("POST /1.0/instances?project=azh HTTP/1.1");
  });

  it("rejects a mismatching pin before any HTTP request bytes are sent", async () => {
    await expect(transport("b".repeat(64)).request("POST", "/1.0/instances", "body"))
      .rejects.toThrowError(/does not match/);
    expect(server.received).toHaveLength(0);
  });

  it("allows an empty pin only with the explicit loopback exemption", async () => {
    await expect(transport("", true).request("GET", "/1.0")).resolves.toMatchObject({ status: 200 });
    expect(() => transport("", false)).toThrowError(IncusConfigError);
  });

  it("validates client certificate bundles", () => {
    expect(loadClientCertificate(bundlePath).cert).toContain("BEGIN CERTIFICATE");
    expect(() => loadClientCertificate(join(directory, "missing.pem"))).toThrowError(IncusConfigError);
  });
});

describe("Incus transport helpers", () => {
  it("normalizes project scoping without duplicating an existing parameter", () => {
    expect(scopeProject("/1.0/instances", "azh")).toBe("/1.0/instances?project=azh");
    expect(scopeProject("/1.0/instances?recursion=1", "azh")).toBe("/1.0/instances?recursion=1&project=azh");
    expect(scopeProject("/1.0/instances?project=other", "azh")).toBe("/1.0/instances?project=azh");
  });

  it("recognizes loopback endpoints and requires pins elsewhere", () => {
    expect(isLoopbackEndpoint("https://localhost:8443")).toBe(true);
    expect(isLoopbackEndpoint("https://127.10.0.1:8443")).toBe(true);
    expect(isLoopbackEndpoint("https://[::1]:8443")).toBe(true);
    expect(isLoopbackEndpoint("https://192.168.1.10:8443")).toBe(false);
    expect(fingerprintRequired("https://localhost:8443", true)).toBe(false);
    expect(fingerprintRequired("https://192.168.1.10:8443", true)).toBe(true);
  });

  it("compares the SHA-256 digest of the DER certificate", () => {
    const raw = Buffer.from("certificate");
    const fingerprint = createHash("sha256").update(raw).digest("hex");
    expect(serverCertAccepted({ raw }, fingerprint)).toBe(true);
    expect(serverCertAccepted({ raw }, fingerprint.toUpperCase())).toBe(true);
    expect(serverCertAccepted({ raw }, "a".repeat(64))).toBe(false);
    expect(serverCertAccepted(null, fingerprint)).toBe(false);
  });
});
