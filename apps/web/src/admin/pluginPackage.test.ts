import { describe, expect, it } from "vitest";
import { integrityOf, isPackageProblem, parsePackage } from "./pluginPackage.ts";

const encoder = new TextEncoder();
const MODULE = encoder.encode("export default () => ({});\n");

async function files(manifest: object, module = MODULE) {
  return [
    { name: "yggdrasil-plugin.json", bytes: encoder.encode(JSON.stringify(manifest)) },
    { name: "plugin.js", bytes: module },
  ];
}

async function manifest(fields: object = {}) {
  return {
    id: "org.example.rating",
    version: "1.0.0",
    name: "Star rating",
    apiVersion: "1.0.0",
    module: "plugin.js",
    integrity: await integrityOf(MODULE),
    provides: { annotationTypes: ["org.example.rating@1"] },
    ...fields,
  };
}

describe("parsePackage", () => {
  it("takes a manifest and the module it pins", async () => {
    const parsed = await parsePackage(await files(await manifest()));
    expect(isPackageProblem(parsed)).toBe(false);
    if (!isPackageProblem(parsed)) expect(parsed.manifest.id).toBe("org.example.rating");
  });

  it("computes SHA-384 integrity", async () => {
    // printf 'abc' | openssl dgst -sha384 -binary | base64
    expect(await integrityOf(encoder.encode("abc"))).toBe(
      "sha384-ywB1P0WjXou1oD1pmsZQBycsMqsO3tFjGotgWkP/W+2AhgcroefMI1i67KE0yCWn",
    );
  });

  it("refuses what does not belong together", async () => {
    const one = (await files(await manifest())).slice(0, 1);
    expect(await parsePackage(one)).toEqual({ code: "files" });
    expect(
      await parsePackage([
        { name: "a.json", bytes: encoder.encode("{") },
        ...one.slice(1),
        {
          name: "plugin.js",
          bytes: MODULE,
        },
      ]),
    ).toEqual({ code: "json" });
    expect(await parsePackage(await files(await manifest(), encoder.encode("// other")))).toEqual({
      code: "integrity",
    });
    expect(
      await parsePackage(
        await files(await manifest({ provides: { annotationTypes: ["org.other.x@1"] } })),
      ),
    ).toEqual({ code: "namespace", ref: "org.other.x@1" });
    const reserved = await parsePackage(await files(await manifest({ id: "ygg.rating" })));
    expect(reserved).toMatchObject({ code: "invalid", pointer: "/id" });
  });
});
