/**
 * The LLM assistant's shared parts (architecture §40): whether the instance has one, the notice
 * that an AI model answers (with the terms' reminder against patient data), the confirmation a
 * project that encrypts its manifest's text asks for, the failures the gateway answers, and a tool loop for the purposes whose tools run
 * in this browser. Each purpose's server route holds its own system prompt and tools; nothing of
 * a conversation is stored, and no patient data, image, annotation or key is ever sent.
 */
import { queryOptions } from "@tanstack/react-query";
import { Checkbox } from "@yggdrasil/ui";
import { Sparkles } from "lucide-react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  type MessageTag,
  useIntl,
} from "react-intl";
import { ApiError, api, type Schemas, unwrap } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { LegalLink, useLegalLinks } from "../shell/LegalLinks.tsx";

export type Message = Schemas["ConversationMessage"];
export type Turn = Schemas["AssistantTurn"];
export type Block = Message["content"][number];
export type ToolUse = Extract<Block, { type: "tool-use" }>;

/** Whether this instance has an LLM assistant, and where its text goes. */
export const assistantQuery = queryOptions({
  queryKey: ["llm"],
  queryFn: async () => unwrap(await api.GET("/v1/llm")),
  staleTime: 5 * 60_000,
});

const messages = defineMessages({
  encryptedTitle: {
    id: "assistant.encryptedTitle",
    defaultMessage: "This project encrypts its manifest's names and guidelines",
  },
  off: { id: "assistant.off", defaultMessage: "The assistant is off on this instance." },
  timeout: {
    id: "assistant.timeout",
    defaultMessage: "The language model did not answer in time. Try again.",
  },
  busy: {
    id: "assistant.busy",
    defaultMessage: "The language model is busy or over its quota. Try again later.",
  },
  failed: {
    id: "assistant.failed",
    defaultMessage: "The language model call failed. If it keeps failing, tell the operator.",
  },
  tooManyTurns: {
    id: "assistant.tooManyTurns",
    defaultMessage: "The assistant took too many steps. Ask a narrower question.",
  },
  maxTokens: {
    id: "assistant.maxTokens",
    defaultMessage: "The assistant's answer was cut off.",
  },
  refusal: { id: "assistant.refusal", defaultMessage: "The provider declined the request." },
  rateLimited: {
    id: "assistant.rateLimited",
    defaultMessage: "You reached today's limit of assistant requests. Try again tomorrow.",
  },
  stopped: { id: "assistant.stopped", defaultMessage: "Stopped." },
  working: { id: "assistant.working", defaultMessage: "Working…" },
});

const noticeMessage = defineMessage<{ model: string; terms: MessageTag }>({
  id: "assistant.notice",
  defaultMessage: "AI assistant ({model}). No patient data: see the <terms>terms of use</terms>.",
});

const noticeNoTermsMessage = defineMessage<{ model: string }>({
  id: "assistant.noticeNoTerms",
  defaultMessage: "AI assistant ({model}). No patient data.",
});

/** The terms' section on what may be typed to the assistant (apps/landing terms.mdx §5). */
const TERMS_SECTION = "#5-acceptable-use";

const encryptedBodyMessage = defineMessage<{ host: string }>({
  id: "assistant.encryptedBody",
  defaultMessage:
    "The server never sees them, but the assistant needs them: this sends them to {host} in plaintext.",
});

const encryptedConfirmMessage = defineMessage<{ host: string }>({
  id: "assistant.encryptedConfirm",
  defaultMessage: "Send them to {host}",
});

const usageMessage = defineMessage<{ input: number; output: number }>({
  id: "assistant.usage",
  defaultMessage: "Tokens used: {input, number} in, {output, number} out.",
});

export const assistantMessages = messages;

/** That an AI model answers, and a reminder of the terms: no patient data. The terms and the
 * privacy notice say where the text goes. */
export function AssistantNotice({ model, guide }: { model: string; guide?: string }) {
  const intl = useIntl();
  const legal = useLegalLinks();
  return (
    <p className="flex items-center gap-1.5 text-xs text-fg-muted" data-guide={guide}>
      <Sparkles aria-hidden className="size-3.5 shrink-0" />
      <span>
        {legal
          ? intl.formatMessage(noticeMessage, {
              model,
              terms: (chunks) => (
                <LegalLink href={`${legal.termsUrl}${TERMS_SECTION}`} guide="legal-terms">
                  {chunks}
                </LegalLink>
              ),
            })
          : intl.formatMessage(noticeNoTermsMessage, { model })}
      </span>
    </p>
  );
}

/** The confirmation before a project's encrypted manifest text goes to the provider. */
export function EncryptedConsent({
  host,
  consent,
  onChange,
}: {
  host: string;
  consent: boolean;
  onChange: (consent: boolean) => void;
}) {
  const intl = useIntl();
  return (
    <div className="flex flex-col gap-1 rounded-control border border-border p-2 text-sm">
      <p className="font-medium">
        <FormattedMessage {...messages.encryptedTitle} />
      </p>
      <p>{intl.formatMessage(encryptedBodyMessage, { host })}</p>
      <Checkbox isSelected={consent} onChange={onChange}>
        {intl.formatMessage(encryptedConfirmMessage, { host })}
      </Checkbox>
    </div>
  );
}

export function UsageLine({ usage }: { usage: { inputTokens: number; outputTokens: number } }) {
  const intl = useIntl();
  return (
    <p className="text-xs text-fg-muted">
      {intl.formatMessage(usageMessage, { input: usage.inputTokens, output: usage.outputTokens })}
    </p>
  );
}

const LLM_ERRORS: Readonly<Record<string, keyof typeof messages>> = {
  "assistant-off": "off",
  "llm-timeout": "timeout",
  "llm-busy": "busy",
  "llm-failed": "failed",
  "llm-misconfigured": "failed",
  "too-many-turns": "tooManyTurns",
  "rate-limited": "rateLimited",
};

/** A gateway failure, in words; `aborted` when the user stopped it. */
export function assistantError(intl: IntlShape, error: unknown, aborted = false): string {
  if (aborted) return intl.formatMessage(messages.stopped);
  const known = error instanceof ApiError ? LLM_ERRORS[error.slug] : undefined;
  return known ? intl.formatMessage(messages[known]) : errorMessage(intl, error);
}

/** The text of a turn's text blocks. */
export function turnText(content: readonly Block[]): string {
  return content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n\n")
    .trim();
}

export interface ToolResult {
  readonly content: string;
  readonly isError: boolean;
}

export interface Loop {
  /** One turn through the gateway. */
  readonly send: (messages: readonly Message[]) => Promise<Turn>;
  /** Runs one tool call in this browser. */
  readonly runTool: (call: ToolUse) => ToolResult | Promise<ToolResult>;
  /** The tools the model is calling now, for the progress line. */
  readonly onTools?: (names: readonly string[]) => void;
  readonly signal?: AbortSignal;
  readonly maxTurns?: number;
}

export interface Outcome {
  /** The conversation, the model's last answer included. */
  readonly messages: readonly Message[];
  /** The model's last text. */
  readonly text: string;
  readonly failure?: "max-tokens" | "refusal" | "too-many-turns" | "aborted";
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
}

/** Runs the conversation from `start`, answering tool calls, until the model is done. */
export async function converse(loop: Loop, start: readonly Message[]): Promise<Outcome> {
  const conversation = [...start];
  const usage = { inputTokens: 0, outputTokens: 0 };
  const maxTurns = loop.maxTurns ?? 12;
  for (let turns = 0; ; turns++) {
    if (loop.signal?.aborted)
      return { messages: conversation, text: "", usage, failure: "aborted" };
    if (turns >= maxTurns)
      return { messages: conversation, text: "", usage, failure: "too-many-turns" };
    const turn = await loop.send(conversation);
    usage.inputTokens += turn.usage.inputTokens;
    usage.outputTokens += turn.usage.outputTokens;
    conversation.push({
      role: "assistant",
      content: turn.content,
      ...(turn.providerState && { providerState: turn.providerState }),
    });
    const calls = turn.content.filter((block): block is ToolUse => block.type === "tool-use");
    if (calls.length > 0) {
      loop.onTools?.(calls.map((call) => call.name));
      const results: Block[] = [];
      for (const call of calls) {
        const result =
          call.input === null
            ? { content: "The arguments were not a JSON object.", isError: true }
            : await loop.runTool(call);
        results.push({
          type: "tool-result",
          toolUseId: call.id,
          content: result.content,
          isError: result.isError,
        });
      }
      conversation.push({ role: "user", content: results });
      continue;
    }
    const text = turnText(turn.content);
    if (turn.stop === "max-tokens")
      return { messages: conversation, text, usage, failure: "max-tokens" };
    if (turn.stop === "refusal") return { messages: conversation, text, usage, failure: "refusal" };
    return { messages: conversation, text, usage };
  }
}

/** A failure of `converse`, in words. */
export function outcomeFailure(intl: IntlShape, failure: NonNullable<Outcome["failure"]>): string {
  const key = {
    "max-tokens": "maxTokens",
    refusal: "refusal",
    "too-many-turns": "tooManyTurns",
    aborted: "stopped",
  } as const;
  return intl.formatMessage(messages[key[failure]]);
}

/** A user message of plain text. */
export function textMessage(text: string): Message {
  return { role: "user", content: [{ type: "text", text }] };
}
