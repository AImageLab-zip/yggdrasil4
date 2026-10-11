/**
 * Saving decrypted bytes on the reader's device (WP-84: an attachment's file), the way the local
 * mapping file is saved (`upload/mapping.ts`, architecture §4.7): a user-initiated save, never
 * through a Blob, a File or an object URL. Where the File System Access API exists the bytes are
 * written through its save dialog; elsewhere they go into a `data:` URL on a link the user's
 * click follows (Chromium, which keeps a download's URL in its history, has the dialog; Firefox
 * keeps no `data:` URL in its history).
 */

/** The File System Access save dialog (Chromium browsers); not in TypeScript's DOM types. */
interface SaveFilePicker {
  showSaveFilePicker?: (options: { suggestedName?: string }) => Promise<{
    createWritable(): Promise<{
      write(data: Uint8Array<ArrayBuffer>): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
}

/** Base64 of `bytes`, built in slices so large files do not overflow the call stack. */
function base64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const slice = 0x8000;
  for (let start = 0; start < bytes.length; start += slice) {
    parts.push(String.fromCharCode(...bytes.subarray(start, start + slice)));
  }
  return btoa(parts.join(""));
}

/**
 * Saves `bytes` as `name` on the reader's device. Resolves to false when the user cancelled the
 * save dialog.
 */
export async function saveToDevice(
  bytes: Uint8Array<ArrayBuffer>,
  name: string,
  mediaType: string,
): Promise<boolean> {
  const picker = (window as SaveFilePicker).showSaveFilePicker;
  if (typeof picker === "function") {
    try {
      const handle = await picker.call(window, { suggestedName: name });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false;
      // Refused (for example in a frame): fall back to the download.
    }
  }
  const link = document.createElement("a");
  link.href = `data:${mediaType};base64,${base64(bytes)}`;
  link.download = name;
  link.rel = "noopener";
  link.click();
  return true;
}
