import { describe, expect, test } from "vitest";
import manifest from "../src/manifest.json" with { type: "json" };
import { EN, IT, PACKAGE_ID } from "../src/messages.ts";
import { contribution, marker, modality, odontogram } from "./host.ts";

/** A message's arguments and plural cases, as text: what a translation must keep. */
const shape = (message: string) =>
  [...message.matchAll(/\{(\w+)(?:, (\w+))?/g)]
    .map((match) => `${match[1]}:${match[2] ?? ""}`)
    .sort();

describe("the plugin's catalogs", () => {
  test("Italian translates every English message, and nothing else", () => {
    expect(Object.keys(IT).sort()).toEqual(Object.keys(EN).sort());
  });

  test.each(Object.keys(EN))("%s keeps its arguments", (id) => {
    expect(shape(IT[id] ?? "")).toEqual(shape(EN[id] ?? ""));
  });

  test("IDs lie under the package's ID, as the catalog requires", () => {
    expect(PACKAGE_ID).toBe(manifest.id);
    for (const id of Object.keys(EN)) {
      expect(id).toMatch(/^it\.unimore\.aimagelab\.dental\.[a-z][A-Za-z0-9]*(\.[a-zA-Z0-9]+)*$/);
    }
  });

  test("every ID the plugin gives the host is in its catalogs", () => {
    const ids = [
      odontogram.nameId,
      odontogram.helpIds?.description,
      odontogram.helpIds?.example,
      marker.nameId,
      marker.helpIds?.description,
      marker.helpIds?.example,
      modality.messageIds?.name,
      modality.messageIds?.description,
      ...(modality.deid?.profiles ?? []).flatMap((choice) => [choice.nameId, choice.descriptionId]),
      ...(modality.deid?.options ?? []).flatMap((choice) => [choice.nameId, choice.descriptionId]),
    ];
    expect(ids).not.toContain(undefined);
    for (const id of ids) {
      expect(EN[id ?? ""], id).toBeDefined();
      expect(IT[id ?? ""], id).toBeDefined();
    }
    // And their English texts are what the plugin registers.
    expect(EN[odontogram.nameId ?? ""]).toBe(odontogram.name);
    expect(EN[modality.messageIds?.name ?? ""]).toBe(modality.descriptor.name);
    expect(contribution.annotationTypes).toHaveLength(2);
  });
});
