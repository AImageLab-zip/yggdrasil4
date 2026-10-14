/**
 * The files of an upload, read from disk only when the ingest asks for their bytes. The ingest
 * pipelines take `File`s (`IngestPipeline.open`) and read them with `slice(start, end)` and
 * `arrayBuffer()`; `DiskFile` gives them that much without holding the file in memory.
 */
import { open, readdir, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";

async function readRange(path: string, start: number, end: number): Promise<ArrayBuffer> {
  const length = Math.max(0, end - start);
  const bytes = new Uint8Array(length);
  const handle = await open(path, "r");
  try {
    let done = 0;
    while (done < length) {
      const { bytesRead } = await handle.read(bytes, done, length - done, start + done);
      if (bytesRead === 0) break;
      done += bytesRead;
    }
    return bytes.buffer.slice(0, done);
  } finally {
    await handle.close();
  }
}

/** A range of a file on disk, as `Blob.slice` gives one. */
class DiskSlice {
  constructor(
    private readonly path: string,
    private readonly start: number,
    private readonly end: number,
  ) {}

  get size(): number {
    return this.end - this.start;
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return readRange(this.path, this.start, this.end);
  }
}

/** A file on disk with the part of `File` that the ingest pipelines use. */
export class DiskFile {
  readonly name: string;

  constructor(
    readonly path: string,
    readonly size: number,
  ) {
    this.name = basename(path);
  }

  slice(start = 0, end = this.size): DiskSlice {
    const clamp = (n: number) => Math.min(this.size, Math.max(0, n < 0 ? this.size + n : n));
    return new DiskSlice(this.path, clamp(start), Math.max(clamp(start), clamp(end)));
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return readRange(this.path, 0, this.size);
  }

  /** As the pipelines' type: they call only what `DiskFile` has. */
  asFile(): File {
    return this as unknown as File;
  }
}

/** A file of the upload and its path from the folder's parent (`folder/sub/name.ext`). */
export interface UploadFile {
  readonly file: DiskFile;
  readonly path: string;
}

/** Names left out of a folder: hidden files and the operating systems' own. */
const SKIPPED = /^(?:\.|Thumbs\.db$|desktop\.ini$)/i;

/**
 * The files under `folder`, in a stable order, with paths that start with the folder's own name,
 * as a browser's folder picker gives them (plugins group other formats by folder). Hidden files
 * and symbolic links are left out.
 */
export async function listFiles(folder: string): Promise<UploadFile[]> {
  const root = resolve(folder);
  const info = await stat(root);
  if (info.isFile()) return [{ file: new DiskFile(root, info.size), path: basename(root) }];
  const top = basename(root);
  const files: UploadFile[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (SKIPPED.test(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const size = (await stat(path)).size;
        const inside = relative(root, path).split(sep).join("/");
        files.push({ file: new DiskFile(path, size), path: `${top}/${inside}` });
      }
    }
  }
  await walk(root);
  return files;
}
