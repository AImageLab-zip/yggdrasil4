import { describe, expect, it } from "vitest";
import { converse, type Message, type Turn } from "./assistant.tsx";

const usage = { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe("the tool loop", () => {
  it("answers each call, then returns the model's text", async () => {
    const turns: Turn[] = [
      {
        content: [
          { type: "tool-use", id: "a", name: "list_docs", input: {} },
          { type: "tool-use", id: "b", name: "read_doc", input: null },
        ],
        stop: "tool-use",
        usage,
      },
      { content: [{ type: "text", text: "Press Annotate." }], stop: "end", usage },
    ];
    const sent: (readonly Message[])[] = [];
    const outcome = await converse(
      {
        send: async (messages) => {
          sent.push([...messages]);
          const turn = turns.shift();
          if (!turn) throw new Error("no turn");
          return turn;
        },
        runTool: (call) => ({ content: `ran ${call.name}`, isError: false }),
      },
      [{ role: "user", content: [{ type: "text", text: "How?" }] }],
    );
    expect(outcome.text).toBe("Press Annotate.");
    expect(outcome.failure).toBeUndefined();
    expect(outcome.usage).toEqual({ inputTokens: 20, outputTokens: 2 });
    expect(sent[1]?.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "tool-result", toolUseId: "a", content: "ran list_docs", isError: false },
        {
          type: "tool-result",
          toolUseId: "b",
          content: "The arguments were not a JSON object.",
          isError: true,
        },
      ],
    });
    expect(outcome.messages).toHaveLength(4);
  });

  it("stops at its turn cap", async () => {
    const outcome = await converse(
      {
        send: async () => ({
          content: [{ type: "tool-use", id: "a", name: "list_docs", input: {} }],
          stop: "tool-use",
          usage,
        }),
        runTool: () => ({ content: "[]", isError: false }),
        maxTurns: 2,
      },
      [{ role: "user", content: [{ type: "text", text: "?" }] }],
    );
    expect(outcome.failure).toBe("too-many-turns");
  });
});
