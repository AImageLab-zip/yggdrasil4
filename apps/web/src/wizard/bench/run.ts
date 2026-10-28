/**
 * The describe benchmark (architecture §40): runs "Describe your project" on each case's
 * description with each model, the browser's own loop and tools (`describe.ts`, the registry, the
 * starter templates, the wizard's checks), and scores the manifest each model validated against
 * the expected one (`score.ts`).
 *
 * Each turn goes to the provider once, through the server's own prompt, tools and adapter
 * (`ygg_api.llm.bench`, the `YGG_LLM_*` settings): no retries. Before every call the runner
 * checks that the most it could cost keeps the run within the budget, and stops otherwise; it
 * stops at once when the provider refuses the key or the model. Never run in CI: it calls a paid
 * service. `scripts/describe-bench.ts` starts it:
 *
 *   node scripts/describe-bench.ts --key-file <path> [--budget-usd 2] [--out results.json]
 *     [--case-reserve-usd 0.5] [--max-tokens 16000] [--prices prices.json] [model[=case,…] …]
 *
 * Without models it runs `YGG_LLM_MODEL` on every case; `model=a,b` runs that model on those
 * cases only. Every model needs a price in `prices.json` (or `--prices`). The key file is read by
 * the Python side only, never here, and nothing written holds it.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, writeFileSync } from "node:fs";
import { registry } from "../../plugins.ts";
import {
  type DescribeContext,
  type DescribeFailure,
  describe,
  firstMessage,
  type Message,
  type Turn,
} from "../describe.ts";
import { checkManifest, emptyManifest } from "../manifest.ts";
import { STARTER_TEMPLATES } from "../templates.ts";
import { type BenchCase, CASES } from "./cases.ts";
import {
  Budget,
  estimateTokens,
  type Price,
  type PriceTable,
  turnCost,
  worstCaseCost,
} from "./cost.ts";
import bundledPrices from "./prices.json" with { type: "json" };
import { type Score, score } from "./score.ts";

/** One model call: the provider's answer, or a `ProviderError`. */
export type TurnFn = (model: string, messages: readonly Message[]) => Promise<Turn>;

/** A failed call. `fatal`: the provider refused the key or the model; the run stops. */
export class ProviderError extends Error {
  constructor(
    readonly kind: string,
    readonly fatal: boolean,
  ) {
    super(kind);
  }
}

class BudgetStop extends Error {}

export interface ModelRun {
  readonly model: string;
  /** Case IDs; every case when absent. */
  readonly cases?: readonly string[];
}

export interface RunOptions {
  readonly models: readonly ModelRun[];
  readonly budgetUsd: number;
  /** The longest answer per call (`YGG_LLM_MAX_TOKENS`): the worst case counts it in full. */
  readonly maxTokens: number;
  /** A case starts only while this much of the budget is left. */
  readonly caseReserveUsd: number;
  readonly prices: PriceTable;
  readonly cases?: readonly BenchCase[];
  readonly log?: (line: string) => void;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type CaseStatus = "done" | "provider-error" | "skipped" | "budget-stop" | "stopped";

export interface CaseResult {
  readonly id: string;
  readonly status: CaseStatus;
  /** Why the loop ended without a manifest, or the provider's failure. */
  readonly failure?: DescribeFailure | string;
  readonly calls: number;
  readonly usage: Usage;
  readonly costUsd: number;
  readonly score?: Score;
  /** The manifest the model validated, and its summary. */
  readonly manifest?: string;
  readonly summary?: string;
}

export interface ModelResult {
  readonly model: string;
  readonly cases: readonly CaseResult[];
  readonly usage: Usage;
  readonly costUsd: number;
}

export interface BenchResults {
  readonly budgetUsd: number;
  readonly spentUsd: number;
  /** Why the run stopped early. */
  readonly stopped?: string;
  readonly prices: { readonly checked: string; readonly source: string };
  readonly models: readonly ModelResult[];
}

/**
 * Tokens of what each call sends besides the conversation: the system prompt and the five tool
 * definitions (`ygg_api/llm/describe.py`, about 3,000 tokens), counted generously.
 */
export const OVERHEAD_TOKENS = 8000;

const context: DescribeContext = {
  registry,
  templates: STARTER_TEMPLATES,
  manifestVersion: 1,
  check: (text) => checkManifest(text, { latestVersion: 0, epoch: 0 }),
};

const noUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

function add(total: Usage, usage: Usage): void {
  total.input += usage.input;
  total.output += usage.output;
  total.cacheRead += usage.cacheRead;
  total.cacheWrite += usage.cacheWrite;
}

export async function runBenchmark(options: RunOptions, turn: TurnFn): Promise<BenchResults> {
  const log = options.log ?? (() => {});
  const cases = options.cases ?? CASES;
  const budget = new Budget(options.budgetUsd);
  for (const run of options.models) {
    if (!options.prices.models[run.model])
      throw new Error(`No price for ${run.model}: add it to the price table first.`);
    for (const id of run.cases ?? [])
      if (!cases.some((c) => c.id === id)) throw new Error(`No case ${id}.`);
  }
  const models: ModelResult[] = [];
  let stopped: string | undefined;

  for (const run of options.models) {
    const price = options.prices.models[run.model] as Price;
    const results: CaseResult[] = [];
    const modelUsage = noUsage();
    let modelCost = 0;
    for (const benchCase of cases.filter((c) => !run.cases || run.cases.includes(c.id))) {
      const usage = noUsage();
      let cost = 0;
      let calls = 0;
      const record = (result: Omit<CaseResult, "id" | "calls" | "usage" | "costUsd">) => {
        results.push({ id: benchCase.id, calls, usage, costUsd: cost, ...result });
        add(modelUsage, usage);
        modelCost += cost;
      };
      if (stopped) {
        record({ status: "skipped", failure: stopped });
        continue;
      }
      if (budget.left < options.caseReserveUsd) {
        log(`${run.model} ${benchCase.id}: skipped, ${budget.left.toFixed(4)} USD left`);
        record({ status: "skipped", failure: "case-reserve" });
        continue;
      }
      const send = async (messages: readonly Message[]): Promise<Turn> => {
        const prompt = OVERHEAD_TOKENS + estimateTokens(JSON.stringify(messages));
        const worst = worstCaseCost(price, prompt, options.maxTokens);
        if (!budget.affords(worst)) throw new BudgetStop();
        calls += 1;
        let answer: Turn;
        try {
          answer = await turn(run.model, messages);
        } catch (error) {
          // A failed call may still be billed (a timeout): count the most it could cost.
          if (!(error instanceof ProviderError && error.fatal)) {
            budget.charge(worst);
            cost += worst;
          }
          throw error;
        }
        const reported = {
          inputTokens: answer.usage.inputTokens,
          outputTokens: answer.usage.outputTokens,
          cacheReadTokens: answer.usage.cacheReadTokens ?? 0,
          cacheWriteTokens: answer.usage.cacheWriteTokens ?? 0,
        };
        const spent = turnCost(price, reported);
        budget.charge(spent);
        cost += spent;
        add(usage, {
          input: reported.inputTokens,
          output: reported.outputTokens,
          cacheRead: reported.cacheReadTokens,
          cacheWrite: reported.cacheWriteTokens,
        });
        return answer;
      };
      try {
        const outcome = await describe({ context, send }, [
          firstMessage(benchCase.description, emptyManifest(1)),
        ]);
        const result = score(benchCase.expected, outcome.manifest, outcome.manifest !== undefined);
        record({
          status: "done",
          score: result,
          ...(outcome.failure && { failure: outcome.failure }),
          ...(outcome.manifest !== undefined && { manifest: outcome.manifest }),
          summary: outcome.summary,
        });
      } catch (error) {
        if (error instanceof BudgetStop) {
          stopped = "budget";
          record({ status: "budget-stop", failure: "budget" });
        } else if (error instanceof ProviderError) {
          if (error.fatal) stopped = error.kind;
          record({ status: error.fatal ? "stopped" : "provider-error", failure: error.kind });
        } else {
          throw error;
        }
      }
      const last = results.at(-1);
      log(
        `${run.model} ${benchCase.id}: ${last?.status}${last?.failure ? ` (${last.failure})` : ""}, ` +
          `${last?.calls} calls, ${cost.toFixed(4)} USD, total ${budget.spent.toFixed(4)} USD` +
          (last?.score ? `, overall ${last.score.overall.toFixed(2)}` : ""),
      );
    }
    models.push({ model: run.model, cases: results, usage: modelUsage, costUsd: modelCost });
  }
  return {
    budgetUsd: options.budgetUsd,
    spentUsd: budget.spent,
    ...(stopped && { stopped }),
    prices: { checked: options.prices.checked, source: options.prices.source },
    models,
  };
}

const fixed = (value: number, digits = 2) => value.toFixed(digits);

/** A Markdown table: per model, tokens, cost and the mean scores of its finished cases. */
export function table(results: BenchResults): string {
  const rows = [
    "| Model | Cases | Valid | Overall | Modalities | Tasks | Choices | Setup | Form | Input tokens (cache read / write) | Output tokens | Cost (USD) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const model of results.models) {
    const scored = model.cases.flatMap((c) => (c.score ? [c.score] : []));
    const mean = (key: keyof Omit<Score, "valid">) =>
      scored.length === 0 ? "–" : fixed(scored.reduce((sum, s) => sum + s[key], 0) / scored.length);
    const u = model.usage;
    rows.push(
      `| ${model.model} | ${scored.length}/${model.cases.length} | ${scored.filter((s) => s.valid).length} | ` +
        `${mean("overall")} | ${mean("modalities")} | ${mean("tasks")} | ${mean("choices")} | ` +
        `${mean("setup")} | ${mean("form")} | ${u.input} (${u.cacheRead} / ${u.cacheWrite}) | ` +
        `${u.output} | ${fixed(model.costUsd, 4)} |`,
    );
  }
  rows.push(
    "",
    `Total: ${fixed(results.spentUsd, 4)} USD of a ${fixed(results.budgetUsd)} USD cap` +
      (results.stopped ? `; stopped early: ${results.stopped}` : "") +
      `. Prices checked ${results.prices.checked} (${results.prices.source}).`,
  );
  return rows.join("\n");
}

// --- The command line ----------------------------------------------------------------------

export interface CommandLine {
  readonly keyFile: string;
  readonly budgetUsd: number;
  readonly caseReserveUsd: number;
  readonly maxTokens: number;
  readonly out?: string;
  readonly prices?: string;
  readonly models: readonly ModelRun[];
}

export function parseArguments(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): CommandLine {
  const flags = new Map<string, string>();
  const models: ModelRun[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2) as [string, string | undefined];
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`--${name} needs a value.`);
      flags.set(name, value);
      continue;
    }
    const [model, list] = arg.split("=", 2) as [string, string | undefined];
    models.push({ model, ...(list && { cases: list.split(",").filter(Boolean) }) });
  }
  const known = ["key-file", "budget-usd", "case-reserve-usd", "max-tokens", "out", "prices"];
  for (const name of flags.keys())
    if (!known.includes(name)) throw new Error(`Unknown option --${name}.`);
  if (models.length === 0 && env.YGG_LLM_MODEL) models.push({ model: env.YGG_LLM_MODEL });
  if (models.length === 0) throw new Error("Name the models, or set YGG_LLM_MODEL.");
  const keyFile = flags.get("key-file") ?? env.YGG_LLM_API_KEY_FILE;
  if (!keyFile) throw new Error("Pass --key-file, or set YGG_LLM_API_KEY_FILE.");
  const number = (name: string, fallback: number) => {
    const raw = flags.get(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error(`--${name}: not a number.`);
    return value;
  };
  const out = flags.get("out");
  const prices = flags.get("prices");
  return {
    keyFile,
    budgetUsd: number("budget-usd", 2),
    caseReserveUsd: number("case-reserve-usd", 0.5),
    maxTokens: number("max-tokens", Number(env.YGG_LLM_MAX_TOKENS ?? 16000)),
    ...(out && { out }),
    ...(prices && { prices }),
    models,
  };
}

/**
 * One turn through `ygg_api.llm.bench`: the server's prompt, tools and Anthropic adapter, with
 * the key the Python settings read from `keyFile`.
 */
export function pythonTurn(root: string, keyFile: string, maxTokens: number): TurnFn {
  return (model, messages) =>
    new Promise((resolve, reject) => {
      const env: Record<string, string | undefined> = {
        ...process.env,
        YGG_LLM_PROVIDER: process.env.YGG_LLM_PROVIDER ?? "anthropic",
        YGG_LLM_MODEL: model,
        YGG_LLM_API_KEY_FILE: keyFile,
        YGG_LLM_MAX_TOKENS: String(maxTokens),
      };
      delete env.YGG_LLM_API_KEY;
      const child = spawn("uv", ["run", "--quiet", "python", "-m", "ygg_api.llm.bench"], {
        cwd: root,
        env,
        stdio: ["pipe", "pipe", "inherit"],
      });
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
      });
      child.on("error", reject);
      child.on("close", (code) => {
        const line = output.trim().split("\n").at(-1) ?? "";
        let answer: { turn?: Turn; problem?: { type: string } } = {};
        try {
          answer = JSON.parse(line);
        } catch {
          // reported below
        }
        if (code === 0 && answer.turn) resolve(answer.turn);
        else reject(new ProviderError(answer.problem?.type ?? `exit-${code}`, code === 3));
      });
      child.stdin.end(JSON.stringify({ messages, locale: "en" }));
    });
}

/** The command: runs the benchmark, prints the table, writes the results. */
export async function main(argv: readonly string[], root: string): Promise<BenchResults> {
  const line = parseArguments(argv, process.env);
  // The key file must be readable by the Python side; its content is never read here.
  accessSync(line.keyFile, constants.R_OK);
  const prices: PriceTable = line.prices
    ? JSON.parse(readFileSync(line.prices, "utf8"))
    : bundledPrices;
  const results = await runBenchmark(
    {
      models: line.models,
      budgetUsd: line.budgetUsd,
      maxTokens: line.maxTokens,
      caseReserveUsd: line.caseReserveUsd,
      prices,
      log: (text) => console.error(text),
    },
    pythonTurn(root, line.keyFile, line.maxTokens),
  );
  console.log(table(results));
  if (line.out) writeFileSync(line.out, `${JSON.stringify(results, null, 2)}\n`);
  return results;
}
