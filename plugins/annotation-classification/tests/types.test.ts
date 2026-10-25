import { PluginRegistry, validatePayload } from "@yggdrasil/plugin-api";
import type { Option } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  classificationTypes,
  multipleChoice,
  ordinalScale,
  singleChoice,
  yesNo,
} from "../src/index.ts";

const options = [
  { id: "benign", name: "Benign" },
  { id: "malignant", name: "Malignant" },
  { id: "unsure", name: "Unsure" },
];
const problems = (result: ReturnType<typeof validatePayload>) =>
  result.ok ? [] : result.problems.map((p) => [p.pointer, p.code]);

it("registers the four classification types", () => {
  const registry = new PluginRegistry();
  for (const type of classificationTypes) registry.registerAnnotationType(type);
  expect(registry.annotationTypes().map((t) => `${t.id}@1`)).toEqual([
    "ygg.classification.single@1",
    "ygg.classification.multi@1",
    "ygg.classification.boolean@1",
    "ygg.classification.ordinal@1",
  ]);
});

describe("single choice", () => {
  it("needs a configured option", () => {
    expect(
      problems(validatePayload(singleChoice, { body: { choice: "benign" } }, { options })),
    ).toEqual([]);
    expect(
      problems(validatePayload(singleChoice, { body: { choice: "other" } }, { options })),
    ).toEqual([["/body/choice", "unknown-option"]]);
  });

  it("takes a selector only without geometry", () => {
    const body = { choice: "benign" };
    const frame = { space: "pixel", frame: 3 };
    expect(problems(validatePayload(singleChoice, { body, selector: frame }, { options }))).toEqual(
      [],
    );
    const point = { ...frame, geometry: { type: "Point", coordinates: [1, 2] } };
    expect(problems(validatePayload(singleChoice, { body, selector: point }, { options }))).toEqual(
      [["/selector/geometry/type", "selector-geometry"]],
    );
  });

  it("gives show-if its option ID", () => {
    expect(singleChoice.conditionValue?.({ choice: "benign" })).toBe("benign");
  });
});

describe("multiple choice", () => {
  const config = { options, minSelected: 1, maxSelected: 2 };

  it("needs configured options within the bounds", () => {
    const check = (choices: string[], conf: object = config) =>
      problems(validatePayload(multipleChoice, { body: { choices } }, conf));
    expect(check(["benign", "unsure"])).toEqual([]);
    expect(check(["benign", "other"])).toEqual([["/body/choices/1", "unknown-option"]]);
    expect(check([])).toEqual([["/body/choices", "too-few"]]);
    expect(check(["benign", "malignant", "unsure"])).toEqual([["/body/choices", "too-many"]]);
    // Without bounds, any subset of the options.
    expect(check([], { options })).toEqual([]);
    expect(check(["benign", "malignant", "unsure"], { options })).toEqual([]);
  });

  it("gives show-if its selection", () => {
    expect(multipleChoice.conditionValue?.({ choices: ["benign"] })).toEqual(["benign"]);
  });
});

describe("yes or no", () => {
  it("takes no configuration", () => {
    expect(problems(validatePayload(yesNo, { body: { value: false } }, undefined))).toEqual([]);
    expect(problems(validatePayload(yesNo, { body: { value: "no" } }, {}))).toEqual([
      ["/body/value", "schema"],
    ]);
    expect(yesNo.conditionValue?.({ value: false })).toBe(false);
  });
});

describe("ordinal scale", () => {
  it("needs a configured level", () => {
    const config = { scale: options };
    expect(problems(validatePayload(ordinalScale, { body: { level: "unsure" } }, config))).toEqual(
      [],
    );
    expect(problems(validatePayload(ordinalScale, { body: { level: "5" } }, config))).toEqual([
      ["/body/level", "unknown-level"],
    ]);
    expect(ordinalScale.conditionValue?.({ level: "unsure" })).toBe("unsure");
  });
});

it("names the option and level IDs that bodies use (manifest rule 6)", () => {
  const choices = { options: options as [Option, Option, ...Option[]] };
  expect(singleChoice.references?.defined(choices)).toEqual(["benign", "malignant", "unsure"]);
  expect(singleChoice.references?.used({ choice: "benign" })).toEqual(["benign"]);
  expect(multipleChoice.references?.defined(choices)).toEqual(["benign", "malignant", "unsure"]);
  expect(multipleChoice.references?.used({ choices: ["benign", "unsure"] })).toEqual([
    "benign",
    "unsure",
  ]);
  const scale: [Option, Option] = [
    { id: "1", name: "Low" },
    { id: "2", name: "High" },
  ];
  expect(ordinalScale.references?.defined({ scale })).toEqual(["1", "2"]);
  expect(ordinalScale.references?.used({ level: "2" })).toEqual(["2"]);
  expect(yesNo.references).toBeUndefined();
});

it("renames and merges the IDs bodies use", () => {
  const map = new Map([
    ["benign", "harmless"],
    ["unsure", "harmless"],
  ]);
  expect(singleChoice.references?.rename({ choice: "benign" }, map)).toEqual({
    choice: "harmless",
  });
  expect(singleChoice.references?.rename({ choice: "malignant" }, map)).toEqual({
    choice: "malignant",
  });
  expect(
    multipleChoice.references?.rename({ choices: ["benign", "malignant", "unsure"] }, map),
  ).toEqual({ choices: ["harmless", "malignant"] });
  expect(ordinalScale.references?.rename({ level: "2" }, new Map([["2", "3"]]))).toEqual({
    level: "3",
  });
});

it("number keys pick, toggle and clear like the inputs (spec §12)", () => {
  const choices = { options: options as [Option, Option, ...Option[]] };
  const single = singleChoice.numberKeys;
  const multi = multipleChoice.numberKeys;
  const boolean = yesNo.numberKeys;
  const ordinal = ordinalScale.numberKeys;
  if (!single || !multi || !boolean || !ordinal) throw new Error("number keys missing");
  expect(single.count(choices)).toBe(3);
  expect(single.pick(choices, undefined, 1)).toEqual({ choice: "malignant" });
  expect(single.pick(choices, { choice: "benign" }, 7)).toEqual({ choice: "benign" });
  // Multiple choice toggles, keeps option order, and an empty selection is unanswered.
  expect(multi.pick(choices, { choices: ["unsure"] }, 0)).toEqual({
    choices: ["benign", "unsure"],
  });
  expect(multi.pick(choices, { choices: ["unsure"] }, 2)).toBeUndefined();
  expect(boolean.count({})).toBe(2);
  expect(boolean.pick({}, undefined, 0)).toEqual({ value: true });
  expect(boolean.pick({}, undefined, 1)).toEqual({ value: false });
  const scale = Array.from({ length: 12 }, (_, i) => ({ id: `l${i}`, name: `L${i}` }));
  const twelve = { scale: scale as [Option, Option, ...Option[]] };
  // Digits reach ten options: 1–9, then 0.
  expect(ordinal.count(twelve)).toBe(10);
  expect(ordinal.pick(twelve, undefined, 9)).toEqual({ level: "l9" });
});

describe("consensus", () => {
  const scale = [
    { id: "low", name: "Low" },
    { id: "mid", name: "Mid" },
    { id: "high", name: "High" },
  ] as [Option, Option, ...Option[]];

  it("takes the majority choice, or none on a tie", () => {
    const vote = singleChoice.consensus;
    const config = { options: options as [Option, Option, ...Option[]] };
    expect(
      vote?.(
        [{ choice: "benign" }, { choice: "malignant" }, { choice: "benign" }],
        "majority-vote",
        config,
      ),
    ).toEqual({ choice: "benign" });
    expect(vote?.([{ choice: "benign" }, { choice: "malignant" }], "majority-vote", config)).toBe(
      undefined,
    );
    expect(vote?.([{ choice: "benign" }], "median", config)).toBeUndefined();
  });

  it("keeps the options most readers chose", () => {
    const config = { options: options as [Option, Option, ...Option[]] };
    expect(
      multipleChoice.consensus?.(
        [{ choices: ["benign", "unsure"] }, { choices: ["benign"] }, { choices: ["unsure"] }],
        "majority-vote",
        config,
      ),
    ).toEqual({ choices: ["benign", "unsure"] });
  });

  it("votes yes or no", () => {
    expect(
      yesNo.consensus?.([{ value: true }, { value: false }, { value: false }], "majority-vote", {}),
    ).toEqual({ value: false });
  });

  it("takes the median level by rank", () => {
    const config = { scale };
    const of = (...levels: string[]) => levels.map((level) => ({ level }));
    expect(ordinalScale.consensus?.(of("low", "high", "mid"), "median", config)).toEqual({
      level: "mid",
    });
    expect(ordinalScale.consensus?.(of("low", "high"), "median", config)).toBeUndefined();
    expect(ordinalScale.consensus?.(of("high", "high"), "median", config)).toEqual({
      level: "high",
    });
    expect(ordinalScale.consensus?.(of("low", "low", "high"), "majority-vote", config)).toEqual({
      level: "low",
    });
  });
});

describe("agreement", () => {
  const config = { options: options as [Option, Option, ...Option[]] };

  it("gives each type's scale, value and categories", () => {
    expect(singleChoice.agreement?.scale).toBe("nominal");
    expect(singleChoice.agreement?.value({ choice: "benign" })).toBe("benign");
    expect(singleChoice.agreement?.categories?.(config).map(({ id }) => id)).toEqual([
      "benign",
      "malignant",
      "unsure",
    ]);
    expect(multipleChoice.agreement?.scale).toBe("set");
    expect(multipleChoice.agreement?.value({ choices: ["benign", "unsure"] })).toEqual([
      "benign",
      "unsure",
    ]);
    expect(yesNo.agreement?.value({ value: true })).toBe("yes");
    expect(yesNo.agreement?.value({ value: false })).toBe("no");
    expect(yesNo.agreement?.categories?.({}).map(({ message }) => message?.defaultMessage)).toEqual(
      ["Yes", "No"],
    );
    expect(ordinalScale.agreement?.scale).toBe("ordinal");
    expect(ordinalScale.agreement?.value({ level: "mid" })).toBe("mid");
  });
});

it("counts a multiple choice's options as its extent", () => {
  expect(multipleChoice.extent?.of?.({ choices: ["a", "b"] }, {} as never)).toEqual([
    { value: 2, unit: "1" },
  ]);
  for (const type of [singleChoice, yesNo, ordinalScale]) expect(type.extent).toBeUndefined();
});
