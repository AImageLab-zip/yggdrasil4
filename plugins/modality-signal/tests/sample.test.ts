import { edfChannels, readEdfHeader } from "@yggdrasil/deid/signal";
import { expect, test } from "vitest";
import { signal } from "../src/index.ts";

test("the wizard preview's sample is an EDF whose channels are the ones ingest records (WP-106)", () => {
  const [series] = signal.previewSamples?.([]) ?? [];
  const [asset] = series?.assets ?? [];
  if (!asset) throw new Error("no sample");
  const header = readEdfHeader(asset.bytes());
  expect(header.kind).toBe("edf");
  const meta = asset.meta.signal;
  expect(meta && "channels" in meta ? meta.channels : undefined).toEqual(edfChannels(header));
  expect(meta && "duration" in meta ? meta.duration : 0).toBe(
    header.records * header.recordDuration,
  );
});
