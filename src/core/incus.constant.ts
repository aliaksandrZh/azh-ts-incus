export const IncusInstanceStatus = {
  RUNNING: "Running",
  STARTED: "Started",
  STARTING: "Starting",
  STOPPED: "Stopped",
  STOPPING: "Stopping",
  FROZEN: "Frozen",
  FREEZING: "Freezing",
  THAWED: "Thawed",
  ABORTING: "Aborting",
  RESTORING: "Restoring",
  MIGRATING: "Migrating",
  RESTARTING: "Restarting",
  ERROR: "Error",
  UNKNOWN: "Unknown",
} as const;

export const INCUS_DEFAULTS = {
  project: "default",
  connectTimeoutMs: 2_000,
  readTimeoutMs: 930_000,
  cliTimeoutMs: 930_000,
  operationWaitSeconds: 900,
  statePollIntervalMs: 500,
} as const;

export const INCUS_ACTIVE_STATES = new Set<string>([
  IncusInstanceStatus.RUNNING,
  IncusInstanceStatus.STARTED,
  IncusInstanceStatus.STARTING,
  IncusInstanceStatus.STOPPING,
  IncusInstanceStatus.FROZEN,
  IncusInstanceStatus.RESTORING,
  IncusInstanceStatus.MIGRATING,
  IncusInstanceStatus.RESTARTING,
]);

export const INCUS_IMAGES_SERVER = "https://images.linuxcontainers.org";
