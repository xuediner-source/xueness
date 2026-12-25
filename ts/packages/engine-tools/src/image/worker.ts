/** Worker thread entry for `prepareImage` and `prepareImageTiles`: decode and re-encode off the event loop. */
import { parentPort, workerData } from "node:worker_threads";
import { ImagePrepareError, prepareImageForModel } from "./prepare.ts";
import { prepareImageTilesForModel } from "./tiles.ts";

const { data, mediaType, maxTiles } = workerData as { data: Uint8Array; mediaType: string; maxTiles?: number };
try {
  const prepared = maxTiles === undefined ? [prepareImageForModel(data, mediaType)] : prepareImageTilesForModel(data, mediaType, maxTiles);
  // Own, exactly sized buffers: the input's cannot be transferred, and an encoder may return a view. The copy
  // is a Uint8Array on purpose: `Buffer.slice` returns another view, and one of a small picture lies in Node's
  // shared pool, which refuses to be transferred (a crop under 32 KB then failed as "unable to decode").
  const results = prepared.map((item) => ({ ...item, data: new Uint8Array(item.data) }));
  parentPort!.postMessage({ results }, results.map((item) => item.data.buffer as ArrayBuffer));
} catch (error) {
  const prepare = error instanceof ImagePrepareError;
  parentPort!.postMessage({ error: { code: prepare ? error.code : "processing_failed", message: prepare ? error.message : "Unable to decode image data" } });
}
