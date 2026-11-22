/**
 * The LLM assistant (spec §11, §12, §13; architecture §40) against a stand-in OpenAI-compatible
 * provider served here (`env.ts`), which answers each purpose by its system prompt:
 * - "Describe your project": the assistant calls the browser's tools, a validated manifest comes
 *   back with what it changes in the draft, and using it fills the wizard's steps; the
 *   description autosaves on the device. Then "Change by instruction" and "Translate texts"
 *   change that draft.
 * - In-app help: the model reads the bundled documentation through the browser's tools.
 * - "Polish" on the statistics page: the methods paragraph alone goes out; a
 *   polished text that drops a figure is not offered for copying, one that keeps them all is.
 *   Then help asked from the workspace's top bar sends the question alone.
 * - A project request's summary in the console, without the requester's identity.
 * The provider sees the text each purpose sends, never anything else of a project.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { LLM_STUB_PORT } from "./env.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  signInAsSuperadmin,
  signInWithOtp,
  submitRequest,
  uniqueEmail,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";

// One stand-in on one port: this file's tests run one after the other, in one worker.
test.describe.configure({ mode: "default" });

const TEMPLATE = JSON.parse(
  readFileSync(new URL("../../../specs/templates/forms-only.json", import.meta.url), "utf8"),
) as { tasks: { name: string }[] } & Record<string, unknown>;

const DESCRIPTION = "Smoking history study: age, smoking status and pack-years at enrolment.";
const SUMMARY = "Drafted a forms-only project with two timepoints.";
const EDITED = "Renamed the quality of life task.";
const QUESTION = "How do I start annotating an item?";
const ANSWER = "Press Annotate in the top bar, or Shift+A (annotate).";
const REQUEST_SUMMARY = "A synthetic CT project. Check: ethics approval is pending.";
const DROPPED = "Two annotators graded the patients, and they mostly agreed.";
const POLISHED = "Polished for the paper.";
const WORKSPACE_QUESTION = "What does the sync cloud mean?";

type Purpose = "describe" | "edit" | "texts" | "help" | "summary" | "polish";

interface Chat {
  messages: { role: string; content: string | null; tool_call_id?: string }[];
  model: string;
  tools?: unknown[];
}

let server: Server;
const chats: { purpose: Purpose; chat: Chat }[] = [];

function purposeOf(chat: Chat): Purpose {
  const system = chat.messages[0]?.content ?? "";
  if (system.includes("Your job: turn the researcher's description")) return "describe";
  if (system.includes("Your job: change the current manifest")) return "edit";
  if (system.includes("write the texts of an imaging")) return "texts";
  if (system.includes("from its documentation")) return "help";
  if (system.includes("triage requests")) return "summary";
  if (system.includes("the methods section of a research paper")) return "polish";
  throw new Error("a purpose this stand-in does not know");
}

const edited = () => ({
  ...TEMPLATE,
  tasks: TEMPLATE.tasks.map((task, index) => (index === 1 ? { ...task, name: "Wellbeing" } : task)),
});

/** The stand-in's answer to one chat. */
function answer(purpose: Purpose, chat: Chat): { message: unknown; done: boolean } {
  const tools = chat.messages.filter((m) => m.role === "tool").length;
  const say = (content: string) => ({ message: { role: "assistant", content }, done: true });
  const call = (id: string, name: string, input: unknown) => ({
    message: toolCall(id, name, input),
    done: false,
  });
  switch (purpose) {
    case "describe":
      // First the modalities, then a manifest to validate, then the summary.
      if (tools === 0) return call("call-1", "list_modalities", {});
      if (tools === 1) return call("call-2", "validate_manifest", { manifest: TEMPLATE });
      return say(SUMMARY);
    case "edit":
      if (tools === 0) return call("call-1", "validate_manifest", { manifest: edited() });
      return say(EDITED);
    case "texts":
      return call("call-1", "write_texts", {
        texts: [{ pointer: "/tasks/1/name", text: "Qualità della vita" }],
      });
    case "help":
      if (tools === 0) return call("call-1", "list_docs", {});
      if (tools === 1) return call("call-2", "read_doc", { path: "annotate" });
      return say(ANSWER);
    case "summary":
      return say(REQUEST_SUMMARY);
    case "polish":
      // First a text without the paragraph's figures, then one that keeps them all.
      if (chats.filter((entry) => entry.purpose === "polish").length === 1) return say(DROPPED);
      return say(`${POLISHED} ${chat.messages[1]?.content ?? ""}`);
  }
}

test.beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const chat = JSON.parse(body) as Chat;
      const purpose = purposeOf(chat);
      chats.push({ purpose, chat });
      const { message, done } = answer(purpose, chat);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [{ finish_reason: done ? "stop" : "tool_calls", message }],
          usage: { prompt_tokens: 1000, completion_tokens: 100 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(LLM_STUB_PORT, "127.0.0.1", resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function toolCall(id: string, name: string, input: unknown) {
  return {
    role: "assistant",
    content: null,
    tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(input) } }],
  };
}

const chatsOf = (purpose: Purpose) =>
  chats.filter((entry) => entry.purpose === purpose).map((entry) => entry.chat);

async function inputValues(page: Page): Promise<string[]> {
  return page
    .locator("main input")
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
}

test("an admin describes the project, then changes and translates the draft", async ({ page }) => {
  test.setTimeout(240_000);
  const project = await FreshProject.create("describe");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/setup`);
  await unlockHere(page);

  const dialog = page.locator('[data-guide="wizard-describe-dialog"]');
  const description = dialog.getByRole("textbox", { name: "Description" });
  await test.step("the dialog marks the AI and starts from the questions", async () => {
    await page.locator('[data-guide="wizard-describe"]').click();
    await expect(dialog.locator('[data-guide="wizard-describe-notice"]')).toContainText(
      "AI assistant (e2e-stub). No patient data",
    );
    await expect(description).toHaveValue(/^Research question or goal:/);
    await expectNoViolations(page);
  });

  await test.step("the description autosaves on the device", async () => {
    await description.fill(DESCRIPTION);
    await page.waitForTimeout(600);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.reload();
    await unlockHere(page);
    await page.locator('[data-guide="wizard-describe"]').click();
    await expect(description).toHaveValue(DESCRIPTION);
  });

  await test.step("the assistant drafts a manifest the wizard's checks pass", async () => {
    await dialog.getByRole("button", { name: "Draft the manifest" }).click();
    const result = dialog.locator('[data-guide="wizard-describe-result"]');
    // What the draft changes, not the model's text.
    await expect(result).toContainText("Quality of life", { timeout: 60_000 });
    await expect(result).not.toContainText(SUMMARY);
    await expect(result).toContainText("Tokens used: 3,000 in, 300 out.");
    await expectNoViolations(page);
    await dialog.getByRole("button", { name: "Use this draft" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("the steps show the draft", async () => {
    await page.goto(`/projects/${project.id}/setup?step=tasks`);
    await unlockHere(page);
    // The step lists the tasks and edits the one selected (list plus detail).
    const row = page.getByRole("option", { name: /^Quality of life/ });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();
    await expect.poll(() => inputValues(page), { timeout: 30_000 }).toContain("Quality of life");
  });

  await test.step("a change by instruction shows what it changes, then fills the steps", async () => {
    await page.locator('[data-guide="wizard-assistant"]').click();
    await page.getByRole("menuitem", { name: "Change by instruction" }).click();
    const edit = page.locator('[data-guide="wizard-assistant-edit"]');
    const instruction = edit.getByRole("textbox", { name: "Instruction" });
    await instruction.fill("Call the quality of life task Wellbeing.");
    await page.waitForTimeout(600);
    await edit.getByRole("button", { name: "Change the draft" }).click();
    const result = edit.locator('[data-guide="wizard-assistant-result"]');
    await expect(result).toContainText("Wellbeing", { timeout: 60_000 });
    await expect(result).not.toContainText(EDITED);
    await expectNoViolations(page);
    await edit.getByRole("button", { name: "Use this draft" }).click();
    await expect(edit).toBeHidden();
    await expect.poll(() => inputValues(page), { timeout: 30_000 }).toContain("Wellbeing");
  });

  await test.step("a translation writes the fields it was given", async () => {
    await page.locator('[data-guide="wizard-assistant"]').click();
    await page.getByRole("menuitem", { name: "Translate texts" }).click();
    const translate = page.locator('[data-guide="wizard-assistant-translate"]');
    await translate.getByRole("button", { name: "Translate", exact: true }).click();
    const result = translate.locator('[data-guide="wizard-assistant-result"]');
    await expect(result).toContainText("Qualità della vita", { timeout: 60_000 });
    await expectNoViolations(page);
    await translate.getByRole("button", { name: "Use these texts" }).click();
    await expect(translate).toBeHidden();
    await expect.poll(() => inputValues(page), { timeout: 30_000 }).toContain("Qualità della vita");
  });

  // Each purpose got its own text and the tools' answers, nothing else of the project.
  const described = chatsOf("describe");
  expect(described).toHaveLength(3);
  expect(described[0]?.model).toBe("e2e-stub");
  expect(described[0]?.messages[1]).toEqual({ role: "user", content: DESCRIPTION });
  const validated = JSON.parse(described[2]?.messages.at(-1)?.content ?? "{}") as {
    valid?: boolean;
  };
  expect(validated.valid).toBe(true);
  expect(chatsOf("edit")[0]?.messages[1]?.content).toContain(
    "Call the quality of life task Wellbeing.",
  );
  const texts = chatsOf("texts")[0];
  expect(texts?.tools).toHaveLength(1);
  // A translation sends the texts only, not the rest of the draft.
  expect(texts?.messages[1]?.content).toContain('"Wellbeing"');
  expect(texts?.messages[1]?.content).not.toContain("manifestVersion");
  expect(errors).toEqual([]);
});

test("a member asks how to use the app and gets an answer from the documentation", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const project = await FreshProject.create("help");
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto("/");
  const dialog = page.locator('[data-guide="help-dialog"]');
  const question = dialog.getByRole("textbox", { name: "Question" });

  await test.step("the question autosaves on the device", async () => {
    await page.locator('[data-guide="guide-button"]').click();
    await page.locator('[data-guide="nav-help"]').click();
    await question.fill(QUESTION);
    await page.waitForTimeout(600);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.locator('[data-guide="guide-button"]').click();
    await page.locator('[data-guide="nav-help"]').click();
    await expect(question).toHaveValue(QUESTION);
    await expectNoViolations(page);
  });

  await test.step("the answer names the pages the model read", async () => {
    await dialog.getByRole("button", { name: "Ask", exact: true }).click();
    const answers = dialog.locator('[data-guide="help-answers"]');
    await expect(answers).toContainText(ANSWER, { timeout: 60_000 });
    await expect(answers.getByRole("link", { name: "Annotating" })).toHaveAttribute(
      "href",
      /\/docs\/annotate\/$/,
    );
    await expect(question).toHaveValue("");
    await expectNoViolations(page);
  });

  const helped = chatsOf("help");
  expect(helped).toHaveLength(3);
  expect(helped[0]?.messages[1]).toEqual({ role: "user", content: QUESTION });
  // The page the model asked for, from the bundled documentation.
  expect(helped[2]?.messages.at(-1)?.content).toContain("Annotation mode");
});

test("a superadmin gets a request's summary without the requester's identity", async ({ page }) => {
  test.setTimeout(120_000);
  await signInAsSuperadmin(page);
  const email = uniqueEmail("requester");
  const title = `Summarized ${Date.now()}`;
  const id = await submitRequest(email, title);
  await page.goto(`/admin/requests/${id}`);
  const summary = page.locator('[data-guide="console-request-summary"]');
  await summary.getByRole("button", { name: "Summarize" }).click();
  await expect(summary).toContainText(REQUEST_SUMMARY, { timeout: 60_000 });
  await expectNoViolations(page);

  const sent = chatsOf("summary")[0]?.messages[1]?.content ?? "";
  expect(sent).toContain(title);
  for (const identity of [email, "Ada Requester", "E2E Institute"]) {
    expect(sent).not.toContain(identity);
  }
});

const STATS_MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic", options: [] },
      layout: "mpr",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "grade",
      name: "Grade",
      type: "ygg.classification.single@1",
      level: "patient",
      required: true,
      readers: 2,
      config: {
        options: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
      },
    },
  ],
});

test("an admin polishes the methods paragraph, then asks for help from the workspace", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { project, sites } = await FreshProject.createActive("polish", STATS_MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("polish-1"));
  const second = await Account.create(uniqueEmail("polish-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const type = "ygg.classification.single@1";
  let item = "";
  for (const [pseudonym, a, b] of [
    ["POL-001", "low", "low"],
    ["POL-002", "high", "high"],
    ["POL-003", "high", "low"],
  ] as const) {
    const { patient } = await project.createSeries(
      site,
      pseudonym,
      "ct",
      "ygg.volume@1",
      undefined,
      {
        study: { timepoint: "baseline" },
      },
    );
    item ||= patient;
    const target = { kind: "patient", id: patient } as const;
    await project.annotate("grade@1", type, target, { body: { choice: a } }, [], first);
    await project.annotate("grade@1", type, target, { body: { choice: b } }, [], second);
  }
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/statistics?tab=methods`);
  await unlockHere(page);

  const methods = page.locator('[data-guide="stats-methods-text"]');
  const polish = page.locator('[data-guide="stats-polish"]');
  const result = polish.locator('[data-guide="stats-polish-result"]');
  const copy = result.getByRole("button", { name: "Copy polished paragraph" });
  let shown: string[] = [];
  let paragraph = "";

  await test.step("the dialog marks the AI before anything goes out", async () => {
    await expect(methods).toContainText("2 readers took part.", { timeout: 60_000 });
    // A paragraph per topic on the page; what goes out is the copied text, a blank line apart.
    shown = await methods.locator("p").allTextContents();
    paragraph = shown.join("\n\n");
    await polish.getByRole("button", { name: "Polish" }).click();
    await expect(polish).toContainText("AI assistant (e2e-stub)");
    expect(chatsOf("polish")).toHaveLength(0);
  });

  await test.step("a text that drops figures is not offered for copying", async () => {
    await polish.getByRole("button", { name: "Polish" }).click();
    await expect(result).toContainText(DROPPED, { timeout: 60_000 });
    await expect(result.getByRole("alert")).toContainText("changed figures");
    await expect(copy).toHaveCount(0);
    await expectNoViolations(page);
  });

  await test.step("a text that keeps every figure is", async () => {
    await polish.getByRole("button", { name: "Polish" }).click();
    await expect(result).toContainText(POLISHED, { timeout: 60_000 });
    await expect(result.getByRole("alert")).toHaveCount(0);
    await expect(copy).toBeVisible();
    // The page's own paragraph stays as generated.
    await expect(methods.locator("p")).toHaveText(shown);
    await expectNoViolations(page);
  });

  // Only the paragraph went out: no pseudonym, no annotator, no answer per item.
  const polished = chatsOf("polish");
  expect(polished).toHaveLength(2);
  for (const chat of polished) {
    expect(chat.tools ?? []).toHaveLength(0);
    expect(chat.messages).toHaveLength(2);
    expect(chat.messages[1]).toEqual({ role: "user", content: paragraph });
    for (const secret of ["POL-00", first.email, second.email, project.admin.email]) {
      expect(chat.messages[1]?.content).not.toContain(secret);
    }
  }

  await test.step("help from the workspace's top bar sends the question alone", async () => {
    const before = chatsOf("help").length;
    await page.goto(`/projects/${project.id}/workspace?item=${item}`);
    await unlockHere(page);
    await page.locator('[data-guide="workspace-help"]').click();
    const dialog = page.locator('[data-guide="help-dialog"]');
    await dialog.getByRole("textbox", { name: "Question" }).fill(WORKSPACE_QUESTION);
    await dialog.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(dialog.locator('[data-guide="help-answers"]')).toContainText(ANSWER, {
      timeout: 60_000,
    });
    await expectNoViolations(page);
    const asked = chatsOf("help").slice(before);
    expect(asked).toHaveLength(3);
    expect(asked[0]?.messages[1]).toEqual({ role: "user", content: WORKSPACE_QUESTION });
    const sent = JSON.stringify(asked.map((chat) => chat.messages));
    for (const secret of ["POL-00", item, project.id]) expect(sent).not.toContain(secret);
  });
  expect(errors).toEqual([]);
});
