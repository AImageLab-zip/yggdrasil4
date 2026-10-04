import { readFileSync } from "node:fs";
import { validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { DeidError, dicomReceipt, STANDARD, TOOL } from "../src/index.ts";

describe("dicomReceipt", () => {
  it("is a valid deid/receipt-v1 with sorted, unique risk flags", () => {
    const receipt = dicomReceipt(
      ["clean-descriptors", "retain-long-modified-dates"],
      ["recognizable-visual-features", "burned-in-annotation", "burned-in-annotation"],
    );
    expect(validate("urn:ygg:schema:deid:receipt:1", receipt)).toEqual({
      ok: true,
      value: receipt,
    });
    expect(receipt).toEqual({
      profile: { id: "ps3.15-basic", version: 1 },
      options: ["retain-long-modified-dates", "clean-descriptors"],
      tool: { name: "@yggdrasil/deid", version: TOOL.version },
      standard: { name: "DICOM", edition: STANDARD.edition },
      riskFlags: ["burned-in-annotation", "recognizable-visual-features"],
    });
  });

  it("names the package's own version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(TOOL).toEqual({ name: pkg.name, version: pkg.version });
  });

  it("rejects options the profile does not implement", () => {
    expect(() => dicomReceipt(["retain-uids"], [])).toThrow(DeidError);
  });
});
