import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { uuidv7 } from "@yggdrasil/crypto";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messages } from "../i18n/index.ts";
import { LabelmapStore } from "./labelmaps.ts";
import { testReviews } from "./reviews.ts";
import { SyncIndicator, UnsavedBoard } from "./SyncIndicator.tsx";
import { AnnotationSession, type Backend, type SlotInfo, slotKey } from "./session.ts";
import { DraftSync } from "./sync.ts";

afterEach(cleanup);

const patient = { kind: "patient" as const, id: uuidv7() };
const info: SlotInfo = {
  taskId: "note",
  taskRef: "note@1",
  type: "ygg.value.text@1",
  target: patient,
};

function backend(): Backend {
  return {
    create: vi.fn(async (_info, id, body, status) => ({
      id,
      revision: 1,
      status,
      body,
      updatedAt: new Date().toISOString(),
    })),
    revise: vi.fn(async () => {
      throw new Error("no revise");
    }),
    submit: async (server) => server,
    remove: async () => {},
    fetchMine: async () => null,
    saveLocal: async () => {},
    deleteLocal: async () => {},
  };
}

function setUp() {
  const session = new AnnotationSession(backend(), {
    localMs: 10,
    serverMs: 10_000,
    retryMs: 50,
    maxRetryMs: 200,
  });
  session.load([info], new Map(), []);
  const masks = new LabelmapStore(
    {
      read: async () => new Uint8Array(),
      parse: async () => {
        throw new Error("no masks");
      },
      write: async () => uuidv7(),
      saveDraft: async () => {},
      loadDrafts: async () => [],
      deleteDraft: async () => {},
    },
    session,
  );
  const sync = new DraftSync(session, {
    loadAnswers: async () => [],
    loadMasks: async () => [],
    deleteAnswer: async () => {},
    deleteMask: async () => {},
    fetchMine: async () => null,
  });
  const unsaved = new UnsavedBoard();
  render(
    <IntlProvider locale="en" messages={messages}>
      <SyncIndicator
        session={session}
        masks={masks}
        reviews={testReviews()}
        sync={sync}
        unsaved={unsaved}
      />
    </IntlProvider>,
  );
  return { session, unsaved };
}

const cloud = () => document.querySelector('[data-guide="sync-state"]') as HTMLElement;

describe("the sync cloud", () => {
  it("says the work is saved, then saving while an answer is on its way", async () => {
    const { session } = setUp();
    expect(cloud().getAttribute("data-state")).toBe("synced");
    expect(screen.getByRole("button", { name: "All changes saved." })).toBeTruthy();
    act(() => session.change(slotKey("note", patient.id), { text: "typed" }));
    expect(cloud().getAttribute("data-state")).toBe("syncing");
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    await expectNoAxeViolations();
    session.dispose();
  });

  it("lists the drafts not saved, with what to do, when pressed", async () => {
    const { session, unsaved } = setUp();
    const retry = vi.fn();
    act(() =>
      unsaved.set([
        {
          key: "slot|note",
          taskId: "note",
          target: patient,
          reason: { kind: "refused", code: "invalid-body" },
          text: '{"text":"typed"}',
          retry,
          discard: () => {},
        },
      ]),
    );
    expect(cloud().getAttribute("data-state")).toBe("problem");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Some changes are not saved." }));
    const details = await screen.findByRole("dialog", { name: "Sync" });
    expect(details.textContent).toContain("The server refused it (invalid-body).");
    await expectNoAxeViolations();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
    session.dispose();
  });
});
