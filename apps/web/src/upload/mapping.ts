/**
 * Saving the local mapping file (spec §4, §7 step 6) from the browser. The format itself
 * (`real_id,pseudonym` CSV) is `@yggdrasil/upload/mapping`, which the `ygg` command line shares.
 */
import { type Mapping, serializeMapping } from "@yggdrasil/upload/mapping";

export {
  formulaLike,
  type Mapping,
  MappingError,
  parseMapping,
  serializeMapping,
} from "@yggdrasil/upload/mapping";

/** The File System Access save dialog (Chromium browsers); not in TypeScript's DOM types. */
interface SaveFilePicker {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }) => Promise<{
    createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
  }>;
}

/**
 * Whether the mapping file is saved through a save dialog. Otherwise it is a download, which the
 * browser lists among its downloads.
 */
export function savesThroughDialog(): boolean {
  return typeof (window as SaveFilePicker).showSaveFilePicker === "function";
}

/**
 * Saves the mapping file to the user's device; it is never stored by the app (no Blob, no object
 * URL) nor sent anywhere. Chromium keeps a download's URL in its history database, which for a
 * `data:` URL is the whole file (checked in WP-41), so where the File System Access API exists the
 * file is written through its save dialog. Elsewhere the text goes into a `data:` URL on a link
 * the user's click follows; Firefox keeps no `data:` URL in its history. Resolves to false when
 * the user cancelled the dialog.
 */
export async function downloadMapping(mapping: Mapping, name: string): Promise<boolean> {
  const text = serializeMapping(mapping);
  const picker = (window as SaveFilePicker).showSaveFilePicker;
  if (typeof picker === "function") {
    try {
      const handle = await picker.call(window, {
        suggestedName: name,
        types: [{ description: "CSV", accept: { "text/csv": [".csv"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false;
      // Refused (for example in a frame): fall back to the download.
    }
  }
  const link = document.createElement("a");
  link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(text)}`;
  link.download = name;
  link.rel = "noopener";
  link.click();
  return true;
}
