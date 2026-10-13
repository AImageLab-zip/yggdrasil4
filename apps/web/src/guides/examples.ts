/**
 * Example images of label guidelines (WP-94, spec §11 step 5, §12): a project admin picks a PNG
 * or JPEG picture, which is de-identified as uploads are (metadata removed, pixels as they are,
 * never converted), encrypted on this device and stored as an asset of role `example`, the
 * project's own; the manifest then names its ID on the option, level or label.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { AssetMeta } from "@yggdrasil/specs";
import { ApiError } from "../api/client.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { uploadAssets } from "../upload/client.ts";
import { sealAssetSource } from "../upload/sealing.ts";

/** The largest example image file taken. */
export const MAX_EXAMPLE_BYTES = 10 * 1024 * 1024;
/** Example images per option, level or label (`common` `exampleImages`). */
export const MAX_EXAMPLES = 4;

/** Why a file cannot be an example image: too large, or not a PNG or JPEG picture. */
export class ExampleRefused extends Error {
  constructor(readonly code: "too-large" | "format") {
    super(code);
    this.name = "ExampleRefused";
  }
}

const isPng = (bytes: Uint8Array) =>
  bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

/** A picture's bytes de-identified, with the metadata of its example asset. */
export async function prepareExample(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; meta: AssetMeta }> {
  if (bytes.length > MAX_EXAMPLE_BYTES) throw new ExampleRefused("too-large");
  const png = isPng(bytes);
  if (!png && !isJpeg(bytes)) throw new ExampleRefused("format");
  const { deidentifyJpeg, deidentifyPng } = await import("@yggdrasil/deid");
  let result: Awaited<ReturnType<typeof deidentifyPng>>;
  try {
    result = png ? deidentifyPng(bytes) : deidentifyJpeg(bytes);
  } catch {
    throw new ExampleRefused("format");
  }
  const { width, height, orientation } = result;
  const image = {
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
    ...(orientation !== undefined && orientation !== 1 && { orientation }),
  };
  return {
    bytes: new Uint8Array(result.bytes),
    meta: {
      kind: "asset",
      format: "example",
      mediaType: png ? "image/png" : "image/jpeg",
      ...(Object.keys(image).length > 0 && { image }),
    },
  };
}

/**
 * Stores `file` as an example image of the project; returns its asset ID. A key epoch that
 * changed meanwhile is fetched and the picture sealed again under a new ID.
 */
export async function storeExample(
  queryClient: QueryClient,
  projectId: string,
  file: File,
): Promise<string> {
  if (file.size > MAX_EXAMPLE_BYTES) throw new ExampleRefused("too-large");
  const { bytes, meta } = await prepareExample(new Uint8Array(await file.arrayBuffer()));
  await queryClient.ensureQueryData(projectKeysQuery(projectId));
  const attempt = async () => {
    // The worker takes the buffer it seals: keep this one for a second attempt.
    const source = await sealAssetSource(projectId, { example: true }, bytes.slice(), meta);
    await uploadAssets(projectId, [source]);
    return source.slot.id;
  };
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof ApiError && error.slug === "stale-epoch")) throw error;
    await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
    return await attempt();
  }
}
