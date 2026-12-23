import type { IImageSummary, IListImagesOptions } from "../core/incus.types.ts";

export function filterImages(
  images: readonly IImageSummary[],
  options: IListImagesOptions = {},
): IImageSummary[] {
  if (options.name === undefined) return [...images];
  return images.filter((image) => {
    options.name!.lastIndex = 0;
    if (options.name!.test(image.fingerprint)) return true;
    return image.references.some((reference) => {
      options.name!.lastIndex = 0;
      return options.name!.test(reference);
    });
  });
}
