import { INCUS_ACTIVE_STATES } from "../core/incus.constant.ts";
import type { IIncusInstanceStatus, IInstanceSummary, IListInstancesOptions } from "../core/incus.types.ts";

export function filterInstances(
  instances: readonly IInstanceSummary[],
  options: IListInstancesOptions = {},
): IInstanceSummary[] {
  const statuses = options.status === undefined
    ? null
    : Array.isArray(options.status)
      ? options.status
      : [options.status];

  return instances.filter((instance) => {
    if (options.type !== undefined && instance.type !== options.type) return false;
    if (statuses !== null && !statuses.includes(instance.status as IIncusInstanceStatus)) return false;
    if (options.name !== undefined) {
      options.name.lastIndex = 0;
      if (!options.name.test(instance.name)) return false;
    }
    return true;
  });
}

export function filterActiveInstances(instances: readonly IInstanceSummary[]): IInstanceSummary[] {
  return instances.filter((instance) => INCUS_ACTIVE_STATES.has(instance.status));
}
