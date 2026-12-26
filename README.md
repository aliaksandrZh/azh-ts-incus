# @aliaksandrzh/azh-ts-incus

A small TypeScript Incus client with two selectable transports: the Incus REST API over mutual TLS, or the Incus CLI. The caller chooses the transport when creating the client; a client instance does not switch transports afterward.

Requires Node.js 26 or newer.

## Install

Configure pnpm to use GitHub Packages for the `@aliaksandrzh` scope:

```ini
@aliaksandrzh:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

Set `NODE_AUTH_TOKEN` in your shell to a GitHub token with `read:packages` permission, then install:

```sh
pnpm add @aliaksandrzh/azh-ts-incus
```

## Usage

### HTTP with mutual TLS

The HTTP transport uses a client certificate trusted by the Incus daemon. The PEM bundle must contain a `CERTIFICATE` block and a `PRIVATE KEY` block. The daemon's server certificate is pinned by its SHA-256 fingerprint; the pin is checked during the TLS handshake before the request is sent.

```ts
import { createIncusClient } from "@aliaksandrzh/azh-ts-incus";

const incus = createIncusClient({
  mode: "http",
  endpoint: "https://127.0.0.1:8443",
  project: "azh",
  certificateFile: "./incus-client.pem",
  fingerprint: process.env.INCUS_FINGERPRINT ?? "",
  allowUnpinnedLoopback: process.env.INCUS_ALLOW_UNPINNED_LOOPBACK === "true",
});
```

An empty fingerprint is rejected unless `allowUnpinnedLoopback` is explicitly enabled and the endpoint is a loopback address. A configured fingerprint is always enforced, including on loopback. Do not enable the exemption for a non-loopback endpoint.

The client certificate must be added to the daemon trust store and restricted to the intended project. The Incus CLI can create the certificate bundle and trust entry; keep the private key in a host-managed secret and do not commit it to the repository.

### Incus CLI

Use this mode when the process already has a configured Incus client and remote:

```ts
const incus = createIncusClient({
  mode: "cli",
  remote: "local",
  project: "azh",
  executable: "incus",
});
```

Omit `remote` to use the local daemon. CLI requests use `incus query` with the project carried as a `?project=` URL parameter (the query command does not accept the global `--project` flag) and invoke the executable without a shell.

## Instances

`createInstance()` provisions an instance without starting it. `startInstance()` and `stopInstance()` are idempotent and wait for the requested state. Deleting a running instance is refused unless `force` is explicitly enabled.

```ts
const name = await incus.createInstance({
  name: "worker-1",
  type: "virtual-machine",
  image: "images:ubuntu/24.04",
  env: { NODE_ENV: "production" },
  config: {
    "limits.cpu": "2",
    "limits.memory": "4GiB",
  },
});

await incus.startInstance(name);
const running = await incus.listInstances({ status: "Running", name: /^worker-/ });
await incus.stopInstance(name);
await incus.deleteInstance(name);
```

An `images:` image reference uses the Linux Containers SimpleStreams server. A local alias or fingerprint can be passed directly. For another remote, pass an explicit image source:

```ts
await incus.createInstance({
  name: "worker-2",
  image: {
    type: "image",
    server: "https://images.example.com",
    protocol: "simplestreams",
    alias: "ubuntu/24.04",
  },
});
```

`listActiveInstances()` includes running and transitional active states. `inspectInstance()` returns the configuration, devices, profiles, and current state. `updateInstance()` applies a partial config/device update; `attachDevices()` is a convenience wrapper for device updates.

## Images

There are two Incus image workflows; neither interprets a Dockerfile.

`buildImage()` imports an unpacked Incus image directory and registers the supplied alias. The directory must contain `metadata.yaml` and either `rootfs/` (container image) or `rootfs.img` (VM image). The directory is tar-streamed to the Incus image API.

```ts
const fingerprint = await incus.buildImage({
  contextPath: "./image/",
  tag: "worker:dev",
});
```

`publishImage()` creates an image from an existing stopped instance and can register one or more aliases:

```ts
const fingerprint = await incus.publishImage({
  instance: "base-image-builder",
  aliases: ["worker:base"],
  properties: { os: "Ubuntu", release: "24.04" },
});
```

Use `listImages()`, `inspectImage()` and `deleteImage()` to manage images. Passing an alias to `deleteImage()` removes that alias; passing a fingerprint removes the image. `aliasOnly: true` forces alias-only deletion.

## Instance files and commands

```ts
await incus.pushFile("worker-1", "/etc/example.conf", "key=value\n", {
  uid: 0,
  gid: 0,
  mode: "0600",
});

const file = await incus.readFile("worker-1", "/etc/example.conf");
await incus.createDirectory("worker-1", "/var/lib/worker", { uid: 1000, gid: 1000, mode: "0755" });
await incus.execInstance("worker-1", ["systemctl", "restart", "example"]);
```

File and exec operations on virtual machines require the Incus guest agent to be running. The package waits for Incus API operations to complete, but does not implement a guest-agent boot retry policy.

## Errors

Operations throw `IncusError`, which includes the operation and, when available, the HTTP status code, CLI exit code, and stderr text. Invalid TLS settings and certificate bundles throw `IncusConfigError`. A running instance cannot be deleted without `force: true` and throws `IncusInstanceRunningError`.

## Development

```sh
pnpm install
pnpm typecheck
pnpm test:unit
pnpm build
```

The unit suite does not require an Incus daemon. The integration suite runs the full create/start/list/stop/delete lifecycle against a real daemon:

```sh
INCUS_INTEGRATION=1 pnpm test:integration
```

The integration suite defaults to the local Incus CLI and project `default`. Set `INCUS_REMOTE` to use a configured remote, `INCUS_PROJECT` to select another project, and `INCUS_IMAGE` / `INCUS_INSTANCE_TYPE` to override the test image or instance type. To use the mutual-TLS transport, set `INCUS_MODE=http`, `INCUS_ENDPOINT`, `INCUS_CERTIFICATE_FILE`, and `INCUS_FINGERPRINT`; the loopback exemption can be enabled explicitly with `INCUS_ALLOW_UNPINNED_LOOPBACK=true`.
