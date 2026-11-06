import { describe, expect, it } from "vitest";
import { definePlugin, fileUrl, host, type PluginHost } from "../src/author.ts";

describe("fileUrl (1.10.0)", () => {
  it("is the host's URL of a package image, undefined without one", () => {
    const factory = definePlugin(() => ({}));
    const url = (name: string) =>
      name === "chart.svg" ? "/v1/plugins/e/files/chart.svg" : undefined;
    factory({
      apiVersion: "1.10.0",
      files: { images: ["chart.svg"], url },
    } as unknown as PluginHost);
    expect(host().files?.images).toEqual(["chart.svg"]);
    expect(fileUrl("chart.svg")).toBe("/v1/plugins/e/files/chart.svg");
    expect(fileUrl("other.png")).toBeUndefined();
    // A host that gives no files (before 1.10.0, or a test's).
    factory({ apiVersion: "1.9.0" } as unknown as PluginHost);
    expect(fileUrl("chart.svg")).toBeUndefined();
  });
});
