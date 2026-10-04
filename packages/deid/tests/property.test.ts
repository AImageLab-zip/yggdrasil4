// Property: whatever the attributes, values and options, no listed attribute keeps its original
// value unless an enabled option retains it (K) or cleans it (C), and private attributes never
// survive.
import { type DicomDataset, type DicomElement, data } from "dcmjs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type AnnexERule, actionFor, deidentify, SUPPORTED_OPTIONS } from "../src/index.ts";
import { EXACT_RULES, firstVr, UNLISTED_SEQUENCE, uidKey } from "./helpers.ts";

const RULES = EXACT_RULES.filter((rule) => !["SQ", "OB", "OW", "UN", "OF"].includes(firstVr(rule)));

const word = fc.string({
  unit: fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"),
  minLength: 1,
  maxLength: 9, // never a dummy value ("ANONYMIZED")
});
const two = (min: number, max: number) =>
  fc.integer({ min, max }).map((n) => String(n).padStart(2, "0"));
const date = fc
  .tuple(fc.integer({ min: 1950, max: 2030 }), two(1, 12), two(1, 28))
  .map(([y, m, d]) => `${y}${m}${d}`);
const time = fc.tuple(two(1, 23), two(0, 59), two(0, 59)).map((parts) => parts.join(""));

/** A value of the attribute's VR that differs from every dummy value. */
function value(rule: AnnexERule): fc.Arbitrary<DicomElement> {
  const vr = firstVr(rule);
  const of = (arbitrary: fc.Arbitrary<unknown>) => arbitrary.map((v) => ({ vr, Value: [v] }));
  switch (vr) {
    case "PN":
      return of(fc.tuple(word, word).map(([f, g]) => ({ Alphabetic: `${f}^${g}` })));
    case "DA":
      return of(date);
    case "DT":
      return of(fc.tuple(date, time).map(([d, t]) => `${d}${t}`));
    case "TM":
      return of(time);
    case "UI":
      return of(
        fc
          .array(fc.nat({ max: 99_999 }), { minLength: 2, maxLength: 6 })
          .map((n) => `1.${n.join(".")}`),
      );
    case "AS":
      return of(fc.integer({ min: 1, max: 120 }).map((n) => `${String(n).padStart(3, "0")}Y`));
    case "DS":
    case "IS":
    case "US":
    case "SS":
    case "UL":
    case "SL":
    case "FL":
    case "FD":
      return of(fc.integer({ min: 1, max: 1000 }));
    default:
      return of(word);
  }
}

const datasets = fc
  .uniqueArray(fc.constantFrom(...RULES), { minLength: 1, maxLength: 40, selector: (r) => r.tag })
  .chain((rules) =>
    fc.tuple(...rules.map((rule) => value(rule).map((element) => [rule, element] as const))),
  );

describe("property", () => {
  it("no listed attribute keeps its value unless an enabled option retains it", async () => {
    await fc.assert(
      fc.asyncProperty(
        datasets,
        fc.subarray([...SUPPORTED_OPTIONS]),
        fc.boolean(),
        async (attributes, options, nested) => {
          const listed: DicomDataset = Object.fromEntries(
            attributes.map(([rule, element]) => [rule.tag, element]),
          );
          const input = new data.DicomDict({});
          input.dict = {
            ...(nested ? { [UNLISTED_SEQUENCE]: { vr: "SQ", Value: [listed] } } : listed),
            "00091010": { vr: "LO", Value: ["private"] },
          };
          const { dataset } = await deidentify(input, { profile: "ps3.15-basic", options, uidKey });
          const out = nested
            ? ((dataset.dict[UNLISTED_SEQUENCE]?.Value ?? [])[0] as DicomDataset)
            : dataset.dict;
          expect(dataset.dict["00091010"]).toBeUndefined();
          for (const [rule, element] of attributes) {
            if (["K", "C"].includes(actionFor(rule, options))) continue;
            // The profile writes these two itself.
            if (!nested && ["00100010", "00100020"].includes(rule.tag)) continue;
            const kept = out[rule.tag]?.Value ?? [];
            expect(kept, `${rule.keyword} (${rule.tag})`).not.toContainEqual(element.Value?.[0]);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("with no option, no listed attribute keeps its value", async () => {
    await fc.assert(
      fc.asyncProperty(datasets, async (attributes) => {
        const input = new data.DicomDict({});
        input.dict = Object.fromEntries(attributes.map(([rule, element]) => [rule.tag, element]));
        const { dataset } = await deidentify(input, {
          profile: "ps3.15-basic",
          options: [],
          uidKey,
        });
        for (const [rule, element] of attributes) {
          expect(dataset.dict[rule.tag]?.Value ?? [], rule.keyword).not.toContainEqual(
            element.Value?.[0],
          );
        }
      }),
      { numRuns: 100 },
    );
  });
});
