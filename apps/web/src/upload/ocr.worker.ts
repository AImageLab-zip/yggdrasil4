/**
 * The OCR worker (WP-93): Tesseract (tesseract.js-core, WebAssembly) with its English LSTM model,
 * both served by this app (no CDN: the CSP allows none), recognizes words in a previewed image
 * for the review's pixel tools. The pixels and the text stay in this worker's memory (Tesseract's
 * in-memory file system included) and go back only to the page.
 */
/// <reference path="./tesseract.d.ts" />

import modelUrl from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";
import { expose } from "@yggdrasil/plugin-api/rpc";
import TesseractCore, {
  type TessBaseApi,
  type TesseractModule,
} from "tesseract.js-core/tesseract-core-simd-lstm.js";
import wasmUrl from "tesseract.js-core/tesseract-core-simd-lstm.wasm?url";
import { greyForOcr, pgm, type TextBox, wordsOfTsv } from "./pixels.ts";

const isGzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;

async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function fetched(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`OCR files not served (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

let engine: Promise<{ module: TesseractModule; api: TessBaseApi }> | undefined;

function start() {
  engine ??= (async () => {
    const [wasm, model] = await Promise.all([fetched(wasmUrl), fetched(modelUrl)]);
    const module = await TesseractCore({
      wasmBinary: wasm.buffer,
      print: () => {},
      printErr: () => {},
    });
    // A server may have sent the model gzip-encoded, and the browser inflated it already.
    module.FS.writeFile("eng.traineddata", isGzip(model) ? await gunzip(model) : model);
    const api = new module.TessBaseAPI();
    if (api.Init(null, "eng", module.OEM_LSTM_ONLY) !== 0) throw new Error("OCR did not start");
    // Burned-in text is scattered over an image, not set in paragraphs.
    api.SetPageSegMode(module.PSM_SPARSE_TEXT);
    return { module, api };
  })();
  engine.catch(() => {
    engine = undefined;
  });
  return engine;
}

const handlers = {
  /** The words in `width` × `height` RGBA pixels, in their coordinates. */
  async recognize(width: number, height: number, rgba: ArrayBuffer): Promise<TextBox[]> {
    const { module, api } = await start();
    const grey = greyForOcr(new Uint8Array(rgba), width, height);
    module.FS.writeFile("/input", pgm(grey.grey, grey.width, grey.height));
    try {
      if (api.SetImageFile(1, 0) !== 0) throw new Error("OCR could not read the image");
      api.Recognize(null);
      return wordsOfTsv(api.GetTSVText(1), grey.scale);
    } finally {
      api.Clear();
      module.FS.unlink("/input");
    }
  },
};

export type OcrHandlers = typeof handlers;

expose(handlers, self as unknown as Parameters<typeof expose>[1]);
