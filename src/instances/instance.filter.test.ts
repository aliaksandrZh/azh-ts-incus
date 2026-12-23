import { describe, expect, it } from "vitest";
import { filterActiveInstances, filterInstances } from "./instance.filter.ts";
import type { IInstanceSummary } from "../core/incus.types.ts";

const instances: IInstanceSummary[] = [
  { name: "worker-a", type: "virtual-machine", status: "Running", statusCode: 103, architecture: "x86_64", createdAt: null, location: null },
  { name: "worker-b", type: "virtual-machine", status: "Stopped", statusCode: 102, architecture: "x86_64", createdAt: null, location: null },
  { name: "db", type: "container", status: "Frozen", statusCode: 110, architecture: "x86_64", createdAt: null, location: null },
];

describe("Incus instance filters", () => {
  it("filters by status, type and name", () => {
    expect(filterInstances(instances, { status: ["Running", "Frozen"], type: "virtual-machine", name: /^worker-/ })).toEqual([instances[0]]);
  });

  it("resets global regular expression state for every instance", () => {
    expect(filterInstances(instances, { name: /worker/g })).toHaveLength(2);
  });

  it("includes transitional and frozen instances in the active set", () => {
    expect(filterActiveInstances(instances).map((instance) => instance.name)).toEqual(["worker-a", "db"]);
  });
});
