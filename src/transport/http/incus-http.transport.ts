import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import type { Readable } from "node:stream";
import { IncusConfigError, IncusError } from "../../errors/incus.error.ts";
import { scopeProject } from "../../core/incus.utils.ts";
import type {
  IncusHttpSettings,
  IncusTransport,
  IncusTransportResponse,
  IncusTransportStreamResponse,
} from "../../core/incus.types.ts";

const FINGERPRINT_PATTERN = /^[0-9a-fA-F]{64}$/;

export function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    const host = new URL(endpoint).hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
    return host === "localhost" || host === "::1" || host.startsWith("127.");
  } catch {
    return false;
  }
}

export function fingerprintRequired(endpoint: string, allowUnpinnedLoopback: boolean): boolean {
  return !(allowUnpinnedLoopback && isLoopbackEndpoint(endpoint));
}

export function serverCertAccepted(
  certificate: { raw?: Buffer } | null,
  fingerprint: string,
): boolean {
  if (!fingerprint.trim() || !certificate?.raw) return false;
  const actual = createHash("sha256").update(certificate.raw).digest("hex");
  return actual.toLowerCase() === fingerprint.trim().toLowerCase();
}

export function loadClientCertificate(certificateFile: string): { cert: string; key: string } {
  let bundle: string;
  try {
    bundle = readFileSync(certificateFile, "utf8");
  } catch (cause) {
    throw new IncusConfigError(
      `Incus client certificate file '${certificateFile}' cannot be read`,
      { cause },
    );
  }
  const cert = firstPemBlock(bundle, "CERTIFICATE");
  const key = firstPemBlock(bundle, "PRIVATE KEY");
  if (cert === null || key === null) {
    throw new IncusConfigError(
      `Incus client certificate file '${certificateFile}' must contain CERTIFICATE and PRIVATE KEY PEM blocks`,
    );
  }
  return { cert, key };
}

function firstPemBlock(bundle: string, label: string): string | null {
  const pattern = /-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?-----END \1-----/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(bundle)) !== null) {
    if (match[1] === label || (label === "PRIVATE KEY" && match[1]!.endsWith("PRIVATE KEY"))) {
      return match[0];
    }
  }
  return null;
}

export { scopeProject } from "../../core/incus.utils.ts";

export interface IncusHttpTransportOptions extends IncusHttpSettings {}

export class IncusHttpTransport implements IncusTransport {
  private readonly endpoint: URL;
  private readonly pinConfigured: boolean;

  constructor(private readonly settings: IncusHttpTransportOptions) {
    let endpoint: URL;
    try {
      endpoint = new URL(settings.endpoint);
    } catch (cause) {
      throw new IncusConfigError("Incus endpoint must be a valid HTTPS URL", { cause });
    }
    if (endpoint.protocol !== "https:") {
      throw new IncusConfigError("Incus HTTP transport requires an HTTPS endpoint");
    }
    if (endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
      throw new IncusConfigError("Incus endpoint must contain only the scheme, host, and optional port");
    }

    const fingerprint = settings.fingerprint.trim();
    this.pinConfigured = fingerprint.length > 0;
    if (this.pinConfigured && !FINGERPRINT_PATTERN.test(fingerprint)) {
      throw new IncusConfigError("Incus fingerprint must be a 64-character SHA-256 hex digest");
    }
    if (!this.pinConfigured && fingerprintRequired(settings.endpoint, settings.allowUnpinnedLoopback)) {
      throw new IncusConfigError(
        "Incus server fingerprint is required; an empty pin is allowed only with allowUnpinnedLoopback on a loopback endpoint",
      );
    }
    this.endpoint = endpoint;
  }

  request(
    method: string,
    path: string,
    body: string | Buffer | null = null,
    headers: OutgoingHttpHeaders = {},
  ): Promise<IncusTransportResponse> {
    return new Promise((resolve, reject) => {
      const scopedPath = scopeProject(path, this.settings.project);
      void this.openSocket(method, scopedPath).then((socket) => {
        const requestHeaders: OutgoingHttpHeaders = {
          Host: this.endpoint.host,
          ...headers,
        };
        if (body !== null) {
          requestHeaders["Content-Type"] ??= Buffer.isBuffer(body) ? "application/octet-stream" : "application/json";
          requestHeaders["Content-Length"] = Buffer.byteLength(body);
        }

        const request = https.request({
          host: this.endpoint.hostname,
          port: Number(this.endpoint.port) || 443,
          method,
          path: scopedPath,
          createConnection: () => socket,
          headers: requestHeaders,
        }, (response) => {
          this.collectResponse(response).then(resolve, reject);
        });
        request.setTimeout(this.settings.timeouts.readTimeoutMs, () => {
          request.destroy(new IncusError(`Incus ${method} ${scopedPath} timed out waiting for data`, {
            operation: `${method} ${scopedPath}`,
          }));
        });
        request.once("error", reject);
        if (body !== null) request.write(body);
        request.end();
      }).catch(reject);
    });
  }

  stream(
    method: string,
    path: string,
    source: Readable | null,
    headers: OutgoingHttpHeaders = {},
  ): Promise<IncusTransportStreamResponse> {
    return new Promise((resolve, reject) => {
      const scopedPath = scopeProject(path, this.settings.project);
      void this.openSocket(method, scopedPath).then((socket) => {
        const request = https.request({
          host: this.endpoint.hostname,
          port: Number(this.endpoint.port) || 443,
          method,
          path: scopedPath,
          createConnection: () => socket,
          headers: { Host: this.endpoint.host, ...headers },
        }, (response) => {
          response.on("error", reject);
          resolve({ status: response.statusCode ?? 0, stream: response });
        });
        request.setTimeout(this.settings.timeouts.readTimeoutMs, () => {
          request.destroy(new IncusError(`Incus ${method} ${scopedPath} timed out waiting for data`, {
            operation: `${method} ${scopedPath}`,
          }));
        });
        request.once("error", reject);
        if (source !== null) {
          source.once("error", (error) => request.destroy(error));
          source.pipe(request);
        } else {
          request.end();
        }
      }).catch(reject);
    });
  }

  private openSocket(method: string, path: string): Promise<tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      const socket = tls.connect({
        host: this.endpoint.hostname,
        port: Number(this.endpoint.port) || 443,
        ...(net.isIP(this.endpoint.hostname) ? {} : { servername: this.endpoint.hostname }),
        cert: this.settings.certificate.cert,
        key: this.settings.certificate.key,
        rejectUnauthorized: false,
      });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new IncusError(`Incus TLS connection timed out for ${method} ${path}`, {
          operation: `${method} ${path}`,
        }));
      }, this.settings.timeouts.connectTimeoutMs);
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.once("secureConnect", () => {
        clearTimeout(timer);
        if (this.pinConfigured && !serverCertAccepted(socket.getPeerCertificate(), this.settings.fingerprint)) {
          socket.destroy();
          reject(new IncusConfigError("Incus daemon certificate does not match the configured SHA-256 fingerprint"));
          return;
        }
        resolve(socket);
      });
    });
  }

  private async collectResponse(response: IncomingMessage): Promise<IncusTransportResponse> {
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return { status: response.statusCode ?? 0, body: Buffer.concat(chunks) };
  }
}
