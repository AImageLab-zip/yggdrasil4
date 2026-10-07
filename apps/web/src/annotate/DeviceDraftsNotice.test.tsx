import { cleanup, render, screen } from "@testing-library/react";
import { uuidv7 } from "@yggdrasil/crypto";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { messages } from "../i18n/index.ts";
import { DeviceDraftsNotice } from "./DeviceDraftsNotice.tsx";
import { AnnotationSession, type Backend, slotKey } from "./session.ts";

afterEach(cleanup);

const info = {
  taskId: "note",
  taskRef: "note@1",
  type: "ygg.value.text@1",
  target: { kind: "patient", id: uuidv7() },
} as const;

/** A backend whose device store refuses every write, as IndexedDB does when its put fails. */
function failingDevice(): Backend {
  const fail = async () => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
  return {
    create: async (_info, id, body, status) => ({
      id,
      revision: 1,
      status,
      body,
      updatedAt: new Date().toISOString(),
    }),
    revise: async (_info, server) => server,
    submit: async (server) => server,
    remove: async () => {},
    fetchMine: async () => null,
    saveLocal: fail,
    deleteLocal: fail,
  };
}

describe("DeviceDraftsNotice", () => {
  it("shows that drafts are not kept once a device write fails", async () => {
    const session = new AnnotationSession(failingDevice(), {
      localMs: 0,
      serverMs: 60_000,
      retryMs: 1000,
      maxRetryMs: 1000,
    });
    session.load([info], new Map(), []);
    const { container } = render(
      <IntlProvider locale="en" messages={messages}>
        <DeviceDraftsNotice device={session.device} />
      </IntlProvider>,
    );
    expect(container.textContent).toBe("");
    session.change(slotKey("note", info.target.id), { text: "kept?" });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This browser is not keeping drafts; changes are saved to the server only.",
    );
    await expectNoAxeViolations();
    session.dispose();
  });
});
