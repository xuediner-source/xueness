/**
 * Pictures for a model that answers questions about them in text: the whole
 * image, plus zoomed crops when it is so large that small text would be lost
 * in the shrunken copy.
 *
 * The thresholds and the crop layout (strips for long or wide images, a 2×2
 * grid otherwise, with a small overlap so a line of text is not cut in half)
 * are ported from luma-mcp `src/image-processor.ts`
 * (https://github.com/JochenYang/luma-mcp, commit e686dd8), MIT License,
 * Copyright (c) 2025 Jochen; see NOTICE.md. Decoding and encoding use
 * this folder's own codecs instead of sharp.
 */
import { encodePng } from "./png.ts";
import { decodeImage, detectImageMediaType, prepareImageForModel, type PreparedImage } from "./prepare.ts";
import { createRaster, type Raster } from "./raster.ts";

const CROP_MIN_DIMENSION = 1800;
const CROP_MIN_PIXELS = 3_500_000;
const MAX_OVERLAP = 96;

export interface ImageRegion { left: number; top: number; width: number; height: number }

/** Crops in reading order; empty when at most one would fit. */
export function cropRegions(width: number, height: number, maxTiles: number): ImageRegion[] {
  if (maxTiles < 2) return [];
  let rows = 1, cols = 1;
  if (height / width >= 1.6) rows = Math.min(maxTiles, Math.max(2, Math.min(4, Math.ceil(height / width))));
  else if (width / height >= 1.6) cols = Math.min(maxTiles, Math.max(2, Math.min(4, Math.ceil(width / height))));
  else if (maxTiles >= 4) { rows = 2; cols = 2; }
  else if (width >= height) cols = maxTiles;
  else rows = maxTiles;
  const overlapX = cols > 1 ? Math.min(MAX_OVERLAP, Math.floor(width * 0.06)) : 0;
  const overlapY = rows > 1 ? Math.min(MAX_OVERLAP, Math.floor(height * 0.06)) : 0;
  const tileWidth = Math.ceil((width + overlapX * (cols - 1)) / cols);
  const tileHeight = Math.ceil((height + overlapY * (rows - 1)) / rows);
  const regions: ImageRegion[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const left = Math.min(col * (tileWidth - overlapX), Math.max(0, width - tileWidth));
      const top = Math.min(row * (tileHeight - overlapY), Math.max(0, height - tileHeight));
      regions.push({ left, top, width: Math.min(tileWidth, width - left), height: Math.min(tileHeight, height - top) });
    }
  }
  return regions;
}

function crop(source: Raster, region: ImageRegion): Raster {
  const target = createRaster(region.width, region.height);
  for (let y = 0; y < region.height; y += 1) {
    const from = ((region.top + y) * source.width + region.left) * 4;
    target.data.set(source.data.subarray(from, from + region.width * 4), y * region.width * 4);
  }
  return target;
}

/** The image fitted to the model budget, then its crops when it is large and `maxTiles` allows them. */
export function prepareImageTilesForModel(data: Uint8Array, mediaType: string, maxTiles: number): PreparedImage[] {
  const whole = prepareImageForModel(data, mediaType);
  const kind = detectImageMediaType(data);
  const width = whole.originalWidth ?? 0, height = whole.originalHeight ?? 0;
  // An animation has no single picture to zoom into, and WebP cannot be decoded here.
  if (maxTiles < 2 || kind === "image/gif" || kind === "image/webp" || Math.max(width, height) < CROP_MIN_DIMENSION && width * height < CROP_MIN_PIXELS) return [whole];
  const raster = decodeImage(data);
  return [whole, ...cropRegions(raster.width, raster.height, maxTiles).map((region) => prepareImageForModel(encodePng(crop(raster, region)), "image/png"))];
}
