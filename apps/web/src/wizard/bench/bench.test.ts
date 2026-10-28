import { expect, describe as group, it } from "vitest";
import type { Message, Turn } from "../describe.ts";
import { blocksPublishing, checkManifest } from "../manifest.ts";
import { CASES } from "./cases.ts";
import { Budget, estimateTokens, type Price, turnCost, worstCaseCost } from "./cost.ts";
import prices from "./prices.json" with { type: "json" };
import {
  OVERHEAD_TOKENS,
  ProviderError,
  parseArguments,
  type RunOptions,
  runBenchmark,
  table,
} from "./run.ts";
import { score, similarity } from "./score.ts";

const byId = (id: string) => {
  const found = CASES.find((c) => c.id === id);
  if (!found) throw new Error(id);
  return found;
};

group("the cases", () => {
  it("are three descriptions whose expected manifests pass the wizard's checks", () => {
    expect(CASES.map((c) => c.id)).toEqual(["chest-xray", "colonoscopy-video", "liver-ct"]);
    for (const c of CASES) {
      expect(c.description.length).toBeGreaterThan(200);
      const problems = checkManifest(c.expected, { latestVersion: 0, epoch: 0 }).filter(
        blocksPublishing,
      );
      expect(problems, c.id).toEqual([]);
    }
  });
});

group("the scorer", () => {
  const expected = byId("liver-ct").expected;
  const manifest = () => JSON.parse(expected);

  it("gives the expected manifest full marks, whatever its IDs, colours and wording", () => {
    expect(score(expected, expected, true).overall).toBe(1);
    const reworded = manifest();
    reworded.modalities[0].id = "abdomen";
    reworded.tasks[0].id = "seg";
    reworded.tasks[0].modality = "abdomen";
    reworded.tasks[0].name = "Segmentation";
    reworded.tasks[0].config.labels = [
      { id: "l", name: "liver", color: "#000000" },
      { id: "t", name: "Focal lesion", color: "#FFFFFF" },
    ];
    reworded.tasks[1].config.options.reverse();
    expect(score(expected, JSON.stringify(reworded), true)).toMatchObject({
      overall: 1,
      choices: 1,
    });
  });

  it("scores what is missing, extra or set up differently", () => {
    const partial = manifest();
    partial.tasks = [{ ...partial.tasks[0], readers: 1, correction: false }];
    partial.tasks[0].config.labels.pop();
    partial.structure.clinicalForm.push({
      id: "bmi",
      name: "BMI",
      type: "ygg.value.number@1",
    });
    const result = score(expected, JSON.stringify(partial), true);
    expect(result.modalities).toBe(1);
    expect(result.tasks).toBeCloseTo(2 / 3); // one of two, nothing extra
    expect(result.choices).toBeCloseTo((2 / 3 + 0) / 2); // one of two labels; LI-RADS missing
    expect(result.setup).toBeCloseTo((1 / 3 + 0) / 2); // level only; LI-RADS missing
    expect(result.form).toBeCloseTo(0.8); // two of two, one extra
    expect(result.overall).toBeGreaterThan(0);
    expect(result.overall).toBeLessThan(1);
  });

  it("gives 0 overall to a manifest that failed the checks, or none", () => {
    expect(score(expected, expected, false)).toMatchObject({ valid: false, overall: 0 });
    expect(score(expected, undefined, false).overall).toBe(0);
    expect(score(expected, "not json", true).overall).toBe(0);
  });

  it("matches names loosely", () => {
    expect(similarity("Tumour", "tumor")).toBe(1);
    expect(similarity("Pleural effusion", "Effusion")).toBe(0.9);
    expect(similarity("Caecal inspection", "Cecum")).toBe(0);
  });
});

const haiku = prices.models["claude-haiku-5-5"] as Price;
const sonnet = prices.models["claude-sonnet-5-5"] as Price;

group("the costs", () => {
  it("price cached and plain input tokens apart", () => {
    // 10,000 input of which 6,000 cache reads and 1,000 cache writes; 2,000 output.
    const usage = {
      inputTokens: 10_000,
      outputTokens: 2_000,
      cacheReadTokens: 6_000,
      cacheWriteTokens: 1_000,
    };
    expect(turnCost(sonnet, usage)).toBeCloseTo(
      (3_000 * 2 + 1_000 * 2.5 + 6_000 * 0.1 + 2_000 * 10) / 1e6,
    );
  });

  it("use the long-prompt rates past their threshold", () => {
    const short = { inputTokens: 100_000, outputTokens: 0 };
    const long = { inputTokens: 100_001, outputTokens: 0 };
    expect(turnCost(haiku, short)).toBeCloseTo(0.01);
    expect(turnCost(haiku, long)).toBeCloseTo(100_001 * 0.5e-6);
    expect(worstCaseCost(haiku, 200_000, 16_000)).toBeCloseTo(
      (200_000 * 0.625 + 16_000 * 2.5) / 1e6,
    );
  });

  it("estimate tokens from above and keep within the cap", () => {
    expect(estimateTokens("abcd")).toBe(2);
    expect(estimateTokens("è")).toBe(1);
    const budget = new Budget(1);
    expect(budget.affords(1)).toBe(true);
    budget.charge(0.4);
    expect(budget.affords(0.6)).toBe(true);
    expect(budget.affords(0.61)).toBe(false);
    expect(() => new Budget(0)).toThrow();
  });
});

/** A stand-in model: validates the case's expected manifest, then sums up. */
function standIn(usage: Turn["usage"], calls: string[] = []) {
  return async (model: string, messages: readonly Message[]): Promise<Turn> => {
    calls.push(model);
    const description = messages[0]?.content[0];
    const text = description?.type === "text" ? description.text : "";
    const benchCase = CASES.find((c) => c.description === text);
    if (messages.length === 1 && benchCase) {
      return {
        content: [
          {
            type: "tool-use",
            id: "t1",
            name: "validate_manifest",
            input: { manifest: JSON.parse(benchCase.expected) },
          },
        ],
        stop: "tool-use",
        usage,
      };
    }
    return { content: [{ type: "text", text: "Done." }], stop: "end", usage };
  };
}

const options = (changes: Partial<RunOptions> = {}): RunOptions => ({
  models: [{ model: "claude-haiku-5-5" }],
  budgetUsd: 2,
  maxTokens: 16_000,
  caseReserveUsd: 0,
  prices,
  ...changes,
});

const usage = {
  inputTokens: 5_000,
  outputTokens: 1_000,
  cacheReadTokens: 4_000,
  cacheWriteTokens: 0,
};

group("the runner", () => {
  it("runs every case, scores it and counts tokens and cost", async () => {
    const results = await runBenchmark(options(), standIn(usage));
    const [model] = results.models;
    expect(model?.cases.map((c) => [c.id, c.status, c.calls, c.score?.overall])).toEqual([
      ["chest-xray", "done", 2, 1],
      ["colonoscopy-video", "done", 2, 1],
      ["liver-ct", "done", 2, 1],
    ]);
    expect(model?.usage).toEqual({
      input: 30_000,
      output: 6_000,
      cacheRead: 24_000,
      cacheWrite: 0,
    });
    const perCall = turnCost(haiku, usage);
    expect(model?.costUsd).toBeCloseTo(6 * perCall);
    expect(results.spentUsd).toBeCloseTo(6 * perCall);
    expect(results.stopped).toBeUndefined();
    expect(table(results)).toContain("| claude-haiku-5-5 | 3/3 | 3 | 1.00 |");
  });

  it("runs a model on the cases it names only", async () => {
    const results = await runBenchmark(
      options({ models: [{ model: "claude-sonnet-5-5", cases: ["liver-ct"] }] }),
      standIn(usage),
    );
    expect(results.models[0]?.cases.map((c) => c.id)).toEqual(["liver-ct"]);
  });

  it("stops before a call that could cross the cap", async () => {
    const calls: string[] = [];
    // One worst-case Sonnet call fits in the cap, two do not.
    const worst = worstCaseCost(sonnet, OVERHEAD_TOKENS + 2_000, 16_000);
    const results = await runBenchmark(
      options({ models: [{ model: "claude-sonnet-5-5" }], budgetUsd: worst * 1.05 }),
      standIn(
        { inputTokens: 9_000, outputTokens: 1_000, cacheReadTokens: 0, cacheWriteTokens: 0 },
        calls,
      ),
    );
    expect(calls).toHaveLength(1);
    expect(results.stopped).toBe("budget");
    expect(results.spentUsd).toBeLessThanOrEqual(results.budgetUsd);
    expect(results.models[0]?.cases.map((c) => c.status)).toEqual([
      "budget-stop",
      "skipped",
      "skipped",
    ]);
  });

  it("skips a case while less than the reserve is left", async () => {
    const calls: string[] = [];
    const perCase = 2 * turnCost(sonnet, usage);
    const results = await runBenchmark(
      options({
        models: [{ model: "claude-sonnet-5-5" }],
        budgetUsd: 1,
        caseReserveUsd: 1 - perCase * 0.5,
      }),
      standIn(usage, calls),
    );
    expect(results.models[0]?.cases.map((c) => c.status)).toEqual(["done", "skipped", "skipped"]);
    expect(calls).toHaveLength(2);
  });

  it("stops at once when the provider refuses the key, and charges failed calls in full", async () => {
    const calls: string[] = [];
    const refused = await runBenchmark(
      options({ models: [{ model: "claude-haiku-5-5" }, { model: "claude-sonnet-5-5" }] }),
      async (model) => {
        calls.push(model);
        throw new ProviderError("llm-misconfigured", true);
      },
    );
    expect(calls).toEqual(["claude-haiku-5-5"]);
    expect(refused.stopped).toBe("llm-misconfigured");
    expect(refused.spentUsd).toBe(0);
    expect(refused.models.flatMap((m) => m.cases.map((c) => c.status))).toEqual([
      "stopped",
      "skipped",
      "skipped",
      "skipped",
      "skipped",
      "skipped",
    ]);

    const timedOut = await runBenchmark(options({ cases: [byId("liver-ct")] }), async () => {
      throw new ProviderError("llm-timeout", false);
    });
    expect(timedOut.models[0]?.cases[0]).toMatchObject({
      status: "provider-error",
      failure: "llm-timeout",
      calls: 1,
    });
    expect(timedOut.spentUsd).toBeGreaterThan(0);
  });

  it("refuses a model without a price", async () => {
    await expect(
      runBenchmark(options({ models: [{ model: "unknown-model" }] }), standIn(usage)),
    ).rejects.toThrow(/No price/);
  });
});

group("the command line", () => {
  it("takes models, cases and options", () => {
    expect(
      parseArguments(
        ["--key-file", "/k", "--budget-usd=1.5", "claude-haiku-5-5", "claude-opus-5-5=liver-ct"],
        {},
      ),
    ).toEqual({
      keyFile: "/k",
      budgetUsd: 1.5,
      caseReserveUsd: 0.5,
      maxTokens: 16_000,
      models: [{ model: "claude-haiku-5-5" }, { model: "claude-opus-5-5", cases: ["liver-ct"] }],
    });
  });

  it("falls back on the settings, and needs a model and a key file", () => {
    const line = parseArguments([], { YGG_LLM_MODEL: "m", YGG_LLM_API_KEY_FILE: "/f" });
    expect(line).toMatchObject({ keyFile: "/f", models: [{ model: "m" }], budgetUsd: 2 });
    expect(() => parseArguments(["--key-file", "/k"], {})).toThrow(/models/);
    expect(() => parseArguments(["m"], {})).toThrow(/key-file/);
    expect(() => parseArguments(["m", "--key-file", "/k", "--nope", "1"], {})).toThrow(/Unknown/);
  });
});
