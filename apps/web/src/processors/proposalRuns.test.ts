// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changedParameters, parseParameters, shortHash } from "./proposalRuns.ts";

const AGENT_READER = new URL(
  "../../../../processors/agent-reader/descriptor.json",
  import.meta.url,
);
const schema = JSON.parse(readFileSync(AGENT_READER, "utf8")).parameters;

describe("proposal runs", () => {
  it("names a run by the parameters that differ from the defaults", () => {
    expect(changedParameters(schema, { sendViews: false, model: "opus", labels: [] })).toEqual([]);
    expect(changedParameters(schema, {})).toEqual([]);
    expect(
      changedParameters(schema, {
        sendViews: true,
        model: "haiku",
        effort: "medium",
        labels: ["liver", "spleen"],
        budgetUsd: 2,
        extra: { a: 1 },
      }),
    ).toEqual([
      "Send views to the model provider: true",
      "Model: haiku",
      "Labels: liver, spleen",
      "Spending cap per scan (USD): 2",
      'extra: {"a":1}',
    ]);
  });

  it("uses the key without a title, and every value without a schema", () => {
    expect(
      changedParameters({ properties: { level: { type: "number", default: 1 } } }, { level: 3 }),
    ).toEqual(["level: 3"]);
    expect(changedParameters(undefined, { model: "opus" })).toEqual(["model: opus"]);
  });

  it("opens parameters' text and shortens hashes", () => {
    expect(parseParameters("")).toEqual({});
    expect(parseParameters('{"model":"haiku"}')).toEqual({ model: "haiku" });
    expect(parseParameters("[1]")).toBeNull();
    expect(parseParameters("{")).toBeNull();
    expect(shortHash("0123456789abcdef")).toBe("01234567");
  });
});
