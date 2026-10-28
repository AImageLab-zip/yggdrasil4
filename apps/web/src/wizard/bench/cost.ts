/**
 * The describe benchmark's spending (architecture §40): each call's cost from the token usage the
 * provider reports and the model's published prices, and a hard cap the runner checks before
 * every call against the most that call could cost.
 */

/** USD per million tokens. */
export interface Rates {
  readonly input: number;
  /** Prompt-cache writes (the 5-minute rate: the gateway's automatic caching). */
  readonly cacheWrite: number;
  readonly cacheRead: number;
  readonly output: number;
}

export interface Price extends Rates {
  /** Higher rates for a call whose prompt is over `over` tokens (cache reads and writes count). */
  readonly longPrompt?: Rates & { readonly over: number };
}

export interface PriceTable {
  readonly checked: string;
  readonly source: string;
  readonly models: Readonly<Record<string, Price>>;
}

/** A turn's usage, as the gateway reports it: `inputTokens` counts the cached tokens too. */
export interface TurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
}

const MILLION = 1_000_000;

function rates(price: Price, promptTokens: number): Rates {
  return price.longPrompt && promptTokens > price.longPrompt.over ? price.longPrompt : price;
}

/** What one call cost. */
export function turnCost(price: Price, usage: TurnUsage): number {
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  const plain = Math.max(0, usage.inputTokens - read - write);
  const r = rates(price, usage.inputTokens);
  return (
    (plain * r.input + write * r.cacheWrite + read * r.cacheRead + usage.outputTokens * r.output) /
    MILLION
  );
}

/**
 * The most a call can cost: every prompt token at the dearest input rate (a cache write) and an
 * answer as long as `maxTokens`.
 */
export function worstCaseCost(price: Price, promptTokens: number, maxTokens: number): number {
  const r = rates(price, promptTokens);
  return (promptTokens * Math.max(r.input, r.cacheWrite) + maxTokens * r.output) / MILLION;
}

/**
 * An upper estimate of a text's tokens: its UTF-8 bytes over 2 (the tokenizers count about 3 to 4
 * bytes per token of English and JSON).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(new TextEncoder().encode(text).length / 2);
}

/** A hard cap on what a run spends. */
export class Budget {
  #spent = 0;

  constructor(readonly capUsd: number) {
    if (!(capUsd > 0)) throw new Error("The budget must be more than 0 USD.");
  }

  get spent(): number {
    return this.#spent;
  }

  get left(): number {
    return this.capUsd - this.#spent;
  }

  /** Whether a call that may cost up to `worstUsd` stays within the cap. */
  affords(worstUsd: number): boolean {
    return this.#spent + worstUsd <= this.capUsd;
  }

  charge(usd: number): void {
    this.#spent += usd;
  }
}
