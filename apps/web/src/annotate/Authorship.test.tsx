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
  it("shows nothing for a valid signature, a retired key's included; a failing one is marked", () => {
    const retired = badge(item({ verified: true, signer: "u1", current: false }));
    expect(retired.container.textContent).toBe("");
    cleanup();
    const { container } = badge(item({ verified: true, signer: "u1", current: true }));
    expect(container.textContent).toBe("");
    cleanup();
    badge(item({ verified: false, reason: "unsigned" }));
    expect(screen.getByText("Author not verified")).toBeTruthy();
  });
});
