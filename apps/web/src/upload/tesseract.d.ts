// The part of tesseract.js-core (Tesseract 5 compiled to WebAssembly, Apache-2.0) the OCR worker
// uses (WP-93): the Emscripten module factory of its SIMD, LSTM-only build and the TessBaseAPI.
declare module "tesseract.js-core/tesseract-core-simd-lstm.js" {
  export interface TessBaseApi {
    Init(datapath: string | null, language: string, oem: number): number;
    SetPageSegMode(mode: number): void;
    /** Reads the image at `/input` in the module's file system. 0 on success. */
    SetImageFile(exifOrientation: number, angle: number): number;
    Recognize(monitor: null): number;
    /** Tab-separated rows: level, page, block, paragraph, line, word, box, confidence, text. */
    GetTSVText(page: number): string;
    /** Forgets the image and its results. */
    Clear(): void;
    End(): void;
  }

  export interface TesseractModule {
    readonly FS: {
      writeFile(path: string, data: Uint8Array): void;
      unlink(path: string): void;
    };
    readonly TessBaseAPI: new () => TessBaseApi;
    readonly OEM_LSTM_ONLY: number;
    readonly PSM_SPARSE_TEXT: number;
  }

  export default function TesseractCore(options: {
    wasmBinary: ArrayBuffer;
    print?: (text: string) => void;
    printErr?: (text: string) => void;
  }): Promise<TesseractModule>;
}
