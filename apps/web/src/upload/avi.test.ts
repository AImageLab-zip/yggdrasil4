import { expect, it } from "vitest";
import { isAvi } from "./ingest.ts";

const bytes = (text: string) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));

it("knows AVI videos by their RIFF form type or their name (WP-87)", () => {
  expect(isAvi("scope.bin", bytes("RIFF\u0000\u0001\u0000\u0000AVI LIST"))).toBe(true);
  expect(isAvi("SCOPE.AVI", new Uint8Array())).toBe(true);
  // A WAVE file is RIFF too, but no video.
  expect(isAvi("voice.wav", bytes("RIFF\u0000\u0001\u0000\u0000WAVEfmt "))).toBe(false);
  expect(isAvi("scope.mp4", bytes("\u0000\u0000\u0000\u0018ftypmp42"))).toBe(false);
});
