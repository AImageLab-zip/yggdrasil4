import { cleanup, render, screen } from "@testing-library/react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { messages } from "../i18n/index.ts";
import { AuthorBadge } from "./Authorship.tsx";
import type { OpenedAnnotation } from "./api.ts";

afterEach(cleanup);

const item = (authorship: OpenedAnnotation["authorship"]) =>
  ({ row: {}, authorship }) as unknown as OpenedAnnotation;

const badge = (annotation: OpenedAnnotation) =>
  render(
    <IntlProvider locale="en" messages={messages}>
      <AuthorBadge item={annotation} />
    </IntlProvider>,
  );

describe("the author badge", () => {
  it("marks a revision signed with a retired key, and nothing for a current one", () => {
    badge(item({ verified: true, signer: "u1", current: false }));
    expect(screen.getByText("Written before the author started over")).toBeTruthy();
    cleanup();
    const { container } = badge(item({ verified: true, signer: "u1", current: true }));
    expect(container.textContent).toBe("");
    cleanup();
    badge(item({ verified: false, reason: "unsigned" }));
    expect(screen.getByText("Author not verified")).toBeTruthy();
  });
});
