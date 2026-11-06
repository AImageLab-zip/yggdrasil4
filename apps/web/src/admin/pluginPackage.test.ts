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

  it("takes the message catalogs and images the manifest lists, each pinned", async () => {
    const en = encoder.encode(JSON.stringify({ "org.example.rating.name": "Star rating" }));
    const svg = encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const listed = await manifest({
      apiVersion: "1.10.0",
      files: [
        { name: "messages.en.json", integrity: await integrityOf(en) },
        { name: "stars.svg", integrity: await integrityOf(svg) },
      ],
      messages: { en: "messages.en.json" },
    });
    const picked = [
      ...(await files(listed)),
      { name: "stars.svg", bytes: svg },
      { name: "messages.en.json", bytes: en },
    ];
    const parsed = await parsePackage(picked);
    if (isPackageProblem(parsed)) throw new Error(parsed.code);
    // In the manifest's order.
    expect(parsed.files.map((file) => file.name)).toEqual(["messages.en.json", "stars.svg"]);

    expect(await parsePackage(picked.slice(0, 3))).toEqual({
      code: "missing",
      name: "messages.en.json",
    });
    expect(await parsePackage([...picked, { name: "more.png", bytes: svg }])).toEqual({
      code: "extra",
      name: "more.png",
    });
    expect(
      await parsePackage([...picked.slice(0, 3), { name: "messages.en.json", bytes: svg }]),
    ).toEqual({ code: "integrity", name: "messages.en.json" });
  });
});
