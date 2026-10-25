import { PluginRegistry, validatePayload } from "@yggdrasil/plugin-api";
import { describe, expect, it } from "vitest";
import { numberValue, textValue, valueTypes } from "../src/index.ts";

const problems = (result: ReturnType<typeof validatePayload>) =>
  result.ok ? [] : result.problems.map((p) => [p.pointer, p.code]);

it("registers the two value types", () => {
  const registry = new PluginRegistry();
  for (const type of valueTypes) registry.registerAnnotationType(type);
  expect(registry.annotationType("ygg.value.number@1")).toBe(numberValue);
  expect(registry.annotationType("ygg.value.text@1")).toBe(textValue);
});

describe("number", () => {
  const check = (value: number, config: object) =>
    problems(validatePayload(numberValue, { body: { value } }, config));

  it("keeps to the config's bounds and integer flag", () => {
    const config = { unit: "a", minimum: 0, maximum: 120, integer: true };
    expect(check(64, config)).toEqual([]);
    expect(check(0, config)).toEqual([]);
    expect(check(-1, config)).toEqual([["/body/value", "below-minimum"]]);
    expect(check(120.5, config)).toEqual([
      ["/body/value", "above-maximum"],
      ["/body/value", "not-integer"],
    ]);
    expect(check(-1e9, {})).toEqual([]);
  });

  it("gives show-if the number", () => {
    expect(numberValue.conditionValue?.({ value: 3.5 })).toBe(3.5);
  });
});

describe("free text", () => {
  it("keeps to the config's length in code points", () => {
    const check = (text: string, config: object) =>
      problems(validatePayload(textValue, { body: { text } }, config));
    expect(check("🦷🦷🦷", { maxLength: 3 })).toEqual([]);
    expect(check("🦷🦷🦷🦷", { maxLength: 3 })).toEqual([["/body/text", "too-long"]]);
    expect(check("", {})).toEqual([["/body/text", "schema"]]);
    expect(textValue.conditionValue?.({ text: "x" })).toBe("x");
  });
});

describe("consensus", () => {
  const of = (...values: number[]) => values.map((value) => ({ value }));

  it("takes the median, the mean or the majority of numbers", () => {
    const config = {};
    expect(numberValue.consensus?.(of(3, 1, 10), "median", config)).toEqual({ value: 3 });
    expect(numberValue.consensus?.(of(3, 1, 11), "mean", config)).toEqual({ value: 5 });
    expect(numberValue.consensus?.(of(2, 2, 7), "majority-vote", config)).toEqual({ value: 2 });
    expect(numberValue.consensus?.(of(2, 7), "majority-vote", config)).toBeUndefined();
    expect(numberValue.consensus?.(of(2, 7), "staple", config)).toBeUndefined();
  });

  it("keeps integer tasks integral", () => {
    expect(numberValue.consensus?.(of(2, 3), "median", { integer: true })).toEqual({ value: 3 });
    expect(numberValue.consensus?.(of(-2, -3), "mean", { integer: true })).toEqual({ value: -3 });
  });

  it("has no rule for free text", () => {
    expect(textValue.consensus).toBeUndefined();
  });
});

describe("agreement", () => {
  it("compares numbers on an interval scale, free text not at all", () => {
    expect(numberValue.agreement?.scale).toBe("interval");
    expect(numberValue.agreement?.value({ value: 4.5 })).toBe(4.5);
    expect(textValue.agreement).toBeUndefined();
  });
});

it("measures text in characters and numbers not at all", () => {
  expect(textValue.extent?.of?.({ text: "né" }, {})).toEqual([{ value: 2, unit: "1" }]);
  expect(textValue.compare).toBeUndefined();
  expect(numberValue.extent).toBeUndefined();
  expect(numberValue.agreement?.scale).toBe("interval");
});
