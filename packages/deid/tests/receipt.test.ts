import { readFileSync } from "node:fs";
import { validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  DeidError,
  dicomReceipt,
  fileReceipt,
  randomFileName,
  STANDARD,
  TOOL,
  withPixelCheck,
} from "../src/index.ts";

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
      profile: { id: "ps3.15-basic", version: 8 },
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

describe("fileReceipt", () => {
  it("is a valid deid/receipt-v1 without options or standard", () => {
    for (const profile of ["ps3.15-basic", "strip-metadata"]) {
      const receipt = fileReceipt(profile, ["photo", "photo"]);
      expect(validate("urn:ygg:schema:deid:receipt:1", receipt).ok).toBe(true);
      expect(receipt).toEqual({
        profile: { id: profile, version: 8 },
        options: [],
        tool: { name: "@yggdrasil/deid", version: TOOL.version },
        riskFlags: ["photo"],
      });
    }
  });

  it("rejects profiles this library does not implement", () => {
    expect(() => fileReceipt("defacing", [])).toThrow(DeidError);
  });
});

describe("randomFileName", () => {
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

  it("keeps only a known extension of the original name", () => {
    const cases = [
      ["Doe_John_1970.nii.gz", ".nii.gz"],
      ["DOE JOHN.NII", ".nii"],
      ["doe.nhdr", ".nrrd"],
      ["doe.nrrd", ".nrrd"],
      ["IMG_0001.JPG", ".jpg"],
      ["doe.jpeg", ".jpeg"],
      ["doe.png", ".png"],
      ["IM000001.dcm", ".dcm"],
      ["IM000001", ""],
      ["Doe.John", ""],
    ] as const;
    for (const [original, extension] of cases) {
      const name = randomFileName(original);
      expect(name).toMatch(new RegExp(`^${uuid}${extension.replaceAll(".", "\\.")}$`));
    }
    expect(randomFileName("a.png")).not.toBe(randomFileName("a.png"));
  });
});

describe("withPixelCheck", () => {
  const flagged = dicomReceipt([], ["burned-in-annotation"]);

  it("records a confirmed flagged series as receipt 1.1", () => {
    const receipt = withPixelCheck(flagged, "cli", true);
    expect(receipt.pixelCheck).toEqual({ client: "cli" });
    expect(validate("urn:ygg:schema:deid:receipt:1", receipt).ok).toBe(true);
  });

  it("adds nothing to an unflagged or unconfirmed series", () => {
    expect(withPixelCheck(dicomReceipt([], []), "web", true)).not.toHaveProperty("pixelCheck");
    expect(withPixelCheck(flagged, "web", false)).not.toHaveProperty("pixelCheck");
    expect(withPixelCheck(withPixelCheck(flagged, "web", true), "web", false)).toEqual(flagged);
  });

  it("records a confirmation given with the rest as receipt 1.2, on the upload page only", () => {
    const receipt = withPixelCheck(flagged, "web", true, true);
    expect(receipt.pixelCheck).toEqual({ client: "web", attested: true });
    expect(validate("urn:ygg:schema:deid:receipt:1", receipt).ok).toBe(true);
    // The command line's confirmation is one already; an unconfirmed series has none.
    expect(withPixelCheck(flagged, "cli", true, true).pixelCheck).toEqual({ client: "cli" });
    expect(withPixelCheck(flagged, "web", false, true)).not.toHaveProperty("pixelCheck");
    expect(withPixelCheck(receipt, "web", true).pixelCheck).toEqual({ client: "web" });
  });
});
