import { describe, expect, it } from "vitest";
import { filterImages } from "./image.filter.ts";
import type { IImageSummary } from "../core/incus.types.ts";

const images: IImageSummary[] = [
  { fingerprint: "a".repeat(64), aliases: ["ubuntu/24.04"], references: ["ubuntu/24.04", "a".repeat(64)], architecture: "x86_64", createdAt: null, sizeBytes: 0, properties: {}, public: false },
  { fingerprint: "b".repeat(64), aliases: [], references: ["b".repeat(64)], architecture: "x86_64", createdAt: null, sizeBytes: 0, properties: {}, public: false },
];

describe("Incus image filters", () => {
  it("matches aliases and fingerprints", () => {
    expect(filterImages(images, { name: /^ubuntu\// })).toEqual([images[0]]);
    expect(filterImages(images, { name: /^b/ })).toEqual([images[1]]);
  });

  it("resets global regular expression state", () => {
    expect(filterImages(images, { name: /ubuntu/g })).toHaveLength(1);
  });
});
