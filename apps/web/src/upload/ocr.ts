/**
 * The page's side of the OCR worker (WP-93): one worker for the upload page, started on the first
 * request (its model and code load then) and stopped when the page goes or the keys lock, so no
 * pixels or text outlive the review.
 */
import { type Remote, transfer, wrap } from "@yggdrasil/plugin-api/rpc";
import type { OcrHandlers } from "./ocr.worker.ts";
import type { TextBox } from "./pixels.ts";

let running: { readonly worker: Worker; readonly remote: Remote<OcrHandlers> } | undefined;

/** The words in a previewed image (its RGBA pixels are copied to the worker). */
export function findText(width: number, height: number, rgba: ArrayBuffer): Promise<TextBox[]> {
  if (!running) {
    const worker = new Worker(new URL("./ocr.worker.ts", import.meta.url), {
      type: "module",
      name: "ygg-ocr",
    });
    running = { worker, remote: wrap<OcrHandlers>(worker) };
  }
  const copy = rgba.slice(0);
  return running.remote.recognize(width, height, transfer(copy, [copy]));
}

/** Stops the OCR worker, dropping what it holds; the next request starts another. */
export function stopOcr(): void {
  running?.worker.terminate();
  running = undefined;
}
