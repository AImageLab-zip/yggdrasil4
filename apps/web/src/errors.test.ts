import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api/client.ts";
import { errorMessage } from "./errors.ts";
import { messages } from "./i18n/index.ts";

const intl = createIntl({ locale: "en", messages });

function problem(status: number, slug: string, detail: string): ApiError {
  return new ApiError(new Response(null, { status }), {
    type: `urn:ygg:problem:${slug}`,
    title: slug,
    status,
    detail,
  });
}

describe("errorMessage", () => {
  it("names expected refusals in the app's words, not as failures", () => {
    for (const [slug, text] of [
      ["already-member", "Already in the project or invited."],
      ["site-name-taken", "Another site has this name."],
      [
        "member-quota",
        "The project has no seat left. Ask the operator to raise its limit of people.",
      ],
    ] as const) {
      const message = errorMessage(intl, problem(409, slug, "Server text in English."));
      expect(message).toBe(text);
    }
  });

  it("keeps the generic wrapper for unknown problems", () => {
    expect(errorMessage(intl, problem(500, "boom", "x"))).toMatch(/x/);
  });
});
