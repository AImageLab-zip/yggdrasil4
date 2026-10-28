import { expect, describe as group, it } from "vitest";
import { registry } from "../plugins.ts";
import {
  changeMessage,
  type DescribeContext,
  describe,
  draftHasContent,
  firstMessage,
  type Message,
  runTool,
  type Turn,
} from "./describe.ts";
import { checkManifest, emptyManifest, parseManifest } from "./manifest.ts";
import { STARTER_TEMPLATES } from "./templates.ts";

const context: DescribeContext = {
  registry,
  templates: STARTER_TEMPLATES,
  manifestVersion: 1,
  check: (text) => checkManifest(text, { latestVersion: 0, epoch: 0 }),
};

const call = (name: string, input: Record<string, unknown> | null = {}) =>
  ({ type: "tool-use", id: `id-${name}`, name, input }) as const;

const template = (id: string) => {
  const text = STARTER_TEMPLATES.find((t) => t.id === id)?.text;
  if (!text) throw new Error(id);
  return JSON.parse(text) as Record<string, unknown>;
};

group("the tools", () => {
  it("list the registry's modalities and annotation types", () => {
    const modalities = JSON.parse(runTool(context, call("list_modalities")).content);
    expect(modalities.map((m: { ref: string }) => m.ref)).toContain("ygg.volume@1");
    const types = JSON.parse(runTool(context, call("list_annotation_types")).content);
    expect(types.map((t: { ref: string }) => t.ref)).toContain("ygg.segmentation.labelmap@1");
    expect(types[0].configSchema).toBeUndefined();
    const [full, unknown] = JSON.parse(
      runTool(
        context,
        call("list_annotation_types", { refs: ["ygg.segmentation.labelmap@1", "x.y@1"] }),
      ).content,
    );
    expect(full.configSchema.$id).toBe("urn:ygg:schema:types:ygg.segmentation.labelmap:config:1");
    expect(unknown).toEqual({ ref: "x.y@1", unknown: true });
  });

  it("give the manifest schema and the templates", () => {
    const schemas = JSON.parse(runTool(context, call("get_manifest_schema")).content);
    expect(schemas.manifest.$id).toBe("urn:ygg:schema:manifest:1");
    expect(schemas.common.$id).toBe("urn:ygg:schema:common:1");
    const list = JSON.parse(runTool(context, call("get_template")).content);
    expect(list).toContainEqual({ id: "forms-only" });
    expect(runTool(context, call("get_template", { id: "forms-only" })).content).toBe(
      STARTER_TEMPLATES.find((t) => t.id === "forms-only")?.text,
    );
    expect(runTool(context, call("get_template", { id: "nope" })).isError).toBe(true);
  });

  it("validate a manifest with the wizard's checks, at the draft's version", () => {
    const good = runTool(
      context,
      call("validate_manifest", { manifest: { ...template("forms-only"), manifestVersion: 7 } }),
    );
    expect(JSON.parse(good.content)).toEqual({ valid: true, problems: [] });
    expect(good.validated?.valid).toBe(true);
    expect(parseManifest(good.validated?.text ?? "")?.manifestVersion).toBe(1);

    const bad = runTool(
      context,
      call("validate_manifest", { manifest: { modalities: [], tasks: [{ id: "x" }] } }),
    );
    const answer = JSON.parse(bad.content);
    expect(answer.valid).toBe(false);
    expect(answer.problems.length).toBeGreaterThan(0);
    expect(answer.problems[0]).toHaveProperty("pointer");
  });

  it("answer bad calls with errors", () => {
    expect(runTool(context, call("list_modalities", null)).isError).toBe(true);
    expect(runTool(context, call("rm_rf")).isError).toBe(true);
    expect(runTool(context, call("validate_manifest", { manifest: [] })).isError).toBe(true);
  });
});

group("the messages", () => {
  it("send the draft only when it holds something", () => {
    expect(draftHasContent(emptyManifest(1))).toBe(false);
    expect(firstMessage("A study.", emptyManifest(1)).content).toEqual([
      { type: "text", text: "A study." },
    ]);
    const draft = STARTER_TEMPLATES[0]?.text ?? "";
    expect(draftHasContent(draft)).toBe(true);
    const [block] = firstMessage("A study.", draft).content;
    expect(block?.type === "text" && block.text.includes('"modalities"')).toBe(true);
    const [change] = changeMessage("A study.", draft, "Add a grade task.").content;
    expect(change?.type === "text" && change.text.endsWith("Add a grade task.")).toBe(true);
  });
});

const turn = (content: Turn["content"], stop: Turn["stop"] = "end"): Turn => ({
  content,
  stop,
  usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

group("the loop", () => {
  it("runs the tools until the model is done, and returns the last valid manifest", async () => {
    const manifest = template("forms-only");
    const replies = [
      turn([{ type: "text", text: "Reading." }, call("list_modalities")], "tool-use"),
      turn([call("validate_manifest", { manifest })], "tool-use"),
      turn([{ type: "text", text: "A forms-only project." }]),
    ];
    const sent: (readonly Message[])[] = [];
    const tools: string[][] = [];
    const outcome = await describe(
      {
        context,
        send: async (messages) => {
          sent.push(structuredClone(messages));
          const reply = replies.shift();
          if (!reply) throw new Error("no reply");
          return reply;
        },
        onTools: (names) => tools.push([...names]),
      },
      [firstMessage("Forms only.", emptyManifest(1))],
    );
    expect(outcome.failure).toBeUndefined();
    expect(outcome.summary).toBe("A forms-only project.");
    expect(parseManifest(outcome.manifest ?? "")?.tasks).toEqual(manifest.tasks);
    expect(outcome.usage).toEqual({ inputTokens: 30, outputTokens: 6 });
    expect(tools).toEqual([["list_modalities"], ["validate_manifest"]]);
    // Each tool call is answered in the next message.
    const second = sent[1] ?? [];
    expect(second.at(-1)?.content).toEqual([
      expect.objectContaining({ type: "tool-result", toolUseId: "id-list_modalities" }),
    ]);
  });

  it("asks once for a valid manifest, then gives up", async () => {
    const replies = [
      turn([{ type: "text", text: "Here." }]),
      turn([{ type: "text", text: "Hm." }]),
    ];
    const outcome = await describe({ context, send: async () => replies.shift() ?? turn([]) }, [
      firstMessage("Something.", emptyManifest(1)),
    ]);
    expect(outcome.failure).toBe("no-manifest");
    expect(outcome.manifest).toBeUndefined();
    const nudge = outcome.messages[2];
    expect(nudge?.role).toBe("user");
  });

  it("stops at the turn cap", async () => {
    const outcome = await describe(
      {
        context,
        send: async () => turn([call("list_modalities")], "tool-use"),
        maxTurns: 3,
      },
      [firstMessage("Loop.", emptyManifest(1))],
    );
    expect(outcome.failure).toBe("too-many-turns");
  });
});
