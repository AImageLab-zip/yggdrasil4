/**
 * "Describe your project" (spec §11): an admin describes the study, the assistant (a stand-in
 * OpenAI-compatible provider served here, `env.ts`) calls the browser's tools, a validated
 * manifest comes back with what it changes in the draft, and using it fills the wizard's steps.
 * The description autosaves on the device. The provider sees the description, never anything
 * else of the project but the draft.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { LLM_STUB_PORT } from "./env.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockHere, unlockWithDeviceKey } from "./helpers.ts";

const TEMPLATE = JSON.parse(
  readFileSync(new URL("../../../specs/templates/forms-only.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const DESCRIPTION = "Smoking history study: age, smoking status and pack-years at enrolment.";
const SUMMARY = "Drafted a forms-only project with two timepoints.";

interface Chat {
  messages: { role: string; content: string | null; tool_call_id?: string }[];
  model: string;
}

let server: Server;
const chats: Chat[] = [];

test.beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const chat = JSON.parse(body) as Chat;
      chats.push(chat);
      const tools = chat.messages.filter((m) => m.role === "tool").length;
      // First the modalities, then a manifest to validate, then the summary.
      const message =
        tools === 0
          ? toolCall("call-1", "list_modalities", {})
          : tools === 1
            ? toolCall("call-2", "validate_manifest", { manifest: TEMPLATE })
            : { role: "assistant", content: SUMMARY };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [{ finish_reason: tools < 2 ? "tool_calls" : "stop", message }],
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

test("an admin describes the project and uses the drafted manifest", async ({ page }) => {
  test.setTimeout(180_000);
  const project = await FreshProject.create("describe");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/setup`);
  await unlockHere(page);

  const dialog = page.locator('[data-guide="wizard-describe-dialog"]');
  const description = dialog.getByRole("textbox", { name: "Description" });
  await test.step("the dialog names the provider and starts from the questions", async () => {
    await page.locator('[data-guide="wizard-describe"]').click();
    await expect(dialog.locator('[data-guide="wizard-describe-notice"]')).toContainText(
      `127.0.0.1:${LLM_STUB_PORT}`,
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
    await expect(result).toContainText(SUMMARY, { timeout: 60_000 });
    await expect(result).toContainText("Tokens used: 3,000 in, 300 out.");
    await expectNoViolations(page);
    await dialog.getByRole("button", { name: "Use this draft" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("the steps show the draft", async () => {
    await page.goto(`/projects/${project.id}/setup?step=tasks`);
    await unlockHere(page);
    await expect
      .poll(
        () =>
          page
            .locator("main input")
            .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value)),
        { timeout: 30_000 },
      )
      .toContain("Quality of life");
  });

  // The provider got the description, the tools' answers, and nothing else of the project.
  expect(chats).toHaveLength(3);
  expect(chats[0]?.model).toBe("e2e-stub");
  expect(chats[0]?.messages[0]?.role).toBe("system");
  expect(chats[0]?.messages[1]).toEqual({ role: "user", content: DESCRIPTION });
  const validated = JSON.parse(chats[2]?.messages.at(-1)?.content ?? "{}") as { valid?: boolean };
  expect(validated.valid).toBe(true);
  expect(errors).toEqual([]);
});
