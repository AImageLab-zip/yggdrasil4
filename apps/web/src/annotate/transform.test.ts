import { type SeriesMeta, validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { transformOf, withTransform } from "./transform.ts";

const A = "01928c4e-7a2b-7c3d-8e4f-5a6b7c8d9e0f";
const B = "01928c4e-7a2b-7c3d-8e4f-5a6b7c8d9e10";

describe("display transforms in series metadata", () => {
  it("sets, replaces and removes one image's transform", () => {
    const base: SeriesMeta = { kind: "series", description: "Photo" };
    const one = withTransform(base, A, 0, { rotation: 90 });
    expect(one.transforms).toEqual([{ asset: A, rotation: 90 }]);
    const two = withTransform(one, B, 2, {
      mirror: true,
      crop: { x: 1, y: 2, width: 3, height: 4 },
    });
    expect(transformOf(two, B, 2)).toEqual({
      mirror: true,
      crop: { x: 1, y: 2, width: 3, height: 4 },
    });
    expect(transformOf(two, B, 0)).toBeUndefined();
    const replaced = withTransform(two, A, 0, { rotation: 180 });
    expect(transformOf(replaced, A, 0)).toEqual({ rotation: 180 });
    expect(replaced.transforms).toHaveLength(2);
    expect(validate("urn:ygg:schema:data:entity-meta:1", replaced).ok).toBe(true);
    const removed = withTransform(withTransform(replaced, A, 0, null), B, 2, null);
    expect(removed).toEqual(base);
  });
});
