// The part of libheif-js (an Emscripten build of libheif with libde265, LGPL-3.0) that
// `heic-decode.ts` uses: the bundle with its WebAssembly inlined, and its JavaScript decoder.
declare module "libheif-js/libheif-wasm/libheif-bundle.mjs" {
  export interface HeifImage {
    get_width(): number;
    get_height(): number;
    is_primary(): boolean;
    /** Writes RGBA pixels (rotation, mirror and crop applied) into `target`; null on failure. */
    display(
      target: { data: Uint8ClampedArray; width: number; height: number },
      done: (result: { data: Uint8ClampedArray } | null) => void,
    ): void;
    free(): void;
  }

  export interface LibHeif {
    HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
  }

  export default function factory(options?: Record<string, unknown>): Promise<LibHeif>;
}
