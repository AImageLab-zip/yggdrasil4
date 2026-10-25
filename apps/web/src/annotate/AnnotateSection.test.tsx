import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { classificationTypes } from "@yggdrasil/annotation-classification";
import { valueTypes } from "@yggdrasil/annotation-values";
import { uuidv7 } from "@yggdrasil/crypto";
import { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { useSyncExternalStore } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FieldContext } from "../fields/check.ts";
import { messages } from "../i18n/index.ts";
import { AnnotateSection } from "./AnnotateSection.tsx";
import type { OpenedAnnotation } from "./api.ts";
import { LabelmapStore, type WorkspaceLabelmaps } from "./labelmaps.ts";
import type { OnVerdict } from "./ReviewSection.tsx";
import { testReviews } from "./reviews.ts";
import {
  AnnotationSession,
  type Backend,
  type LocalDraft,
  type ServerAnnotation,
  slotKey,
} from "./session.ts";
import type { WorkspaceShapes } from "./shapes.ts";
import { type Section, slotsOf } from "./tasks.ts";

afterEach(cleanup);

const registry = new PluginRegistry();
for (const type of [...classificationTypes, ...valueTypes]) registry.registerAnnotationType(type);

const tasks: Task[] = [
  {
    id: "finding",
    name: "Finding",
    type: "ygg.classification.single@1",
    level: "series",
    modality: "ct",
    required: true,
    config: {
      options: [
        { id: "normal", name: "Normal" },
        { id: "lesion", name: "Lesion" },
      ],
    },
  },
  {
    id: "description",
    name: "Lesion description",
    type: "ygg.value.text@1",
    level: "series",
    modality: "ct",
    showIf: { op: "eq", ref: "finding", value: "lesion" },
  },
];
const seriesId = uuidv7();
const section: Section = { level: "series", target: { kind: "series", id: seriesId }, tasks };
const manifest = { manifestVersion: 1, modalities: [], tasks } as never;
const FINDING = slotKey("finding", seriesId);

/** A workspace without labelmap tasks. */
const noLabelmaps = (session: AnnotationSession): WorkspaceLabelmaps => ({
  layer: {
    labelmaps: [],
    opacity: 0.55,
    tool: null,
    geometry: () => {},
    stroke: () => {},
    disarm: () => {},
  },
  tasks: new Map(),
  tool: null,
  brush: { mode: "brush", size: 10, range: {}, grow3d: false, follow: true },
  geometry: undefined,
  geometryOf: () => undefined,
  millimetres: () => true,
  store: new LabelmapStore(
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
  ),
  arm: () => {},
  disarm: () => {},
  setBrush: () => {},
  opacity: 0.55,
  setOpacity: () => {},
  interpolate: () => false,
  shown: new Set(),
  toggle: () => {},
  visible: () => true,
  setVisible: () => {},
  start: async () => {},
  unreadable: () => undefined,
  paint: () => "locked",
});

function backend() {
  const stamp = () => new Date().toISOString();
  return {
    create: vi.fn<Backend["create"]>(async (_info, id, body, status) => ({
      id,
      revision: 1,
      status,
      body,
      updatedAt: stamp(),
    })),
    revise: vi.fn<Backend["revise"]>(async (_info, server, body, status) => ({
      ...server,
      revision: server.revision + 1,
      status,
      body,
      updatedAt: stamp(),
    })),
    submit: vi.fn<Backend["submit"]>(async (server) => ({ ...server, status: "submitted" })),
    remove: vi.fn<Backend["remove"]>(async () => {}),
    fetchMine: vi.fn<Backend["fetchMine"]>(async () => null),
    saveLocal: vi.fn<Backend["saveLocal"]>(async () => {}),
    deleteLocal: vi.fn<Backend["deleteLocal"]>(async () => {}),
  } satisfies Backend;
}

/** A section without geometry tasks. */
const noShapes: WorkspaceShapes = {
  layer: {
    shapes: [],
    tool: null,
    series: null,
    selected: null,
    select: () => {},
    sketches: [],
    sketch: () => {},
    add: () => {},
    change: () => {},
    cut: () => {},
    remove: () => {},
    disarm: () => {},
  },
  tool: null,
  tasks: new Map(),
  arm: () => {},
  disarm: () => {},
  remove: () => {},
  select: () => {},
  relabel: () => {},
  cutHole: () => {},
  resolve: () => {},
  reveal: () => {},
  place: () => false,
  pending: new Set(),
  taken: new Set(),
  adopt: () => {},
  addShape: () => false,
};

function renderSection(
  session: AnnotationSession,
  extra: {
    annotations?: OpenedAnnotation[];
    canReview?: boolean;
    onVerdict?: OnVerdict;
    /** The manifest's submission mode; these tests press Submit unless they say `auto`. */
    submission?: "auto" | "explicit";
    /** Another section of the same series (its tasks also the show-if context). */
    section?: Section;
  } = {},
) {
  const shown = extra.section ?? section;
  const Host = () => {
    const slots = useSyncExternalStore(
      (listener) => session.subscribe(listener),
      () => session.getSnapshot(),
    );
    const context: FieldContext = {
      items: shown.tasks,
      path: { series: seriesId },
      answer: (id, target) => {
        const value = slots.get(slotKey(id, target.id))?.value as { choice?: string } | undefined;
        return value?.choice;
      },
    };
    return (
      <AnnotateSection
        projectId={uuidv7()}
        submission={extra.submission ?? "explicit"}
        section={shown}
        heading="Series · CT"
        slots={slots}
        session={session}
        registry={registry}
        context={context}
        mine={new Map()}
        canWrite
        active={FINDING}
        onActivate={() => {}}
        onChange={(key, _task, value, derivedFrom) =>
          session.change(key, value, derivedFrom ? { derivedFrom } : {})
        }
        onSubmitted={() => {}}
        canReview={extra.canReview ?? false}
        onVerdict={extra.onVerdict ?? (async () => "sent" as const)}
        reviews={testReviews()}
        taskName={(task) => String(task.name)}
        shapes={noShapes}
        labelmaps={noLabelmaps(session)}
        annotations={extra.annotations ?? []}
        toolKeys={new Map()}
      />
    );
  };
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" messages={messages}>
        <Host />
      </IntlProvider>
    </QueryClientProvider>,
  );
}

describe("AnnotateSection", () => {
  it("shows the tasks with show-if, requires answers to submit, and submits them", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    session.load(slotsOf(manifest, [section]), new Map(), []);
    renderSection(session);
    const user = userEvent.setup();

    expect(screen.getByRole("radiogroup", { name: "Finding" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Lesion description" })).toBeNull();
    // Nothing answered: nothing to submit.
    const submit = screen.getByRole("button", { name: "Submit" });
    expect(submit.hasAttribute("disabled") || submit.getAttribute("data-disabled")).toBeTruthy();

    await user.click(screen.getByRole("radio", { name: /Lesion/ }));
    const description = await screen.findByRole("textbox", { name: "Lesion description" });
    await user.type(description, "Hyperdense");
    expect(screen.getByText("Unsaved changes.")).toBeTruthy();
    await expectNoAxeViolations();

    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getAllByText("Submitted")).toHaveLength(2));
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.create.mock.calls.map((call) => call[3])).toEqual(["submitted", "submitted"]);
    session.dispose();
  });

  it("auto submission: a complete answer is submitted as it saves, with no Submit button", async () => {
    const api = backend();
    const session = new AnnotationSession(api, {
      localMs: 10,
      serverMs: 50,
      retryMs: 50,
      maxRetryMs: 200,
    });
    session.setSubmission("auto");
    session.load(slotsOf(manifest, [section]), new Map(), []);
    renderSection(session, { submission: "auto" });
    const user = userEvent.setup();

    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: /Lesion/ }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[3]).toBe("submitted");
    // An edit of the submitted answer stays submitted: a submitted revision.
    await user.click(screen.getByRole("radio", { name: /Normal/ }));
    await waitFor(() => expect(api.revise).toHaveBeenCalledTimes(1));
    expect(api.revise.mock.calls[0]?.[3]).toBe("submitted");
    session.dispose();
  });

  it("a task of a type this app cannot show (relations, withdrawn) does not block Submit", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    const relation = {
      id: "same-lesion",
      name: "Same lesion",
      type: "ygg.relation.link@1",
      level: "series",
      modality: "ct",
      required: true,
      config: { relations: [{ id: "same", name: "Same lesion as" }] },
    } as Task;
    const withRelation: Section = { ...section, tasks: [...tasks, relation] };
    session.load(slotsOf(manifest, [withRelation]), new Map(), []);
    renderSection(session, { section: withRelation });
    const user = userEvent.setup();

    expect(
      screen.getByText("Same lesion: this field type or its settings are not usable here."),
    ).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: /Normal/ }));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[3]).toBe("submitted");
    await waitFor(() => expect(screen.getAllByText("Submitted")).toHaveLength(1));
    session.dispose();
  });

  it("deletes a hidden task's draft even when every shown answer is submitted", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    const stamp = new Date().toISOString();
    const finding: ServerAnnotation = {
      id: uuidv7(),
      revision: 1,
      status: "submitted",
      body: { choice: "normal" },
      updatedAt: stamp,
    };
    // Written on another device while "Lesion" was chosen there, then hidden.
    const description: ServerAnnotation = {
      id: uuidv7(),
      revision: 1,
      status: "draft",
      body: { text: "Hyperdense" },
      updatedAt: stamp,
    };
    session.load(
      slotsOf(manifest, [section]),
      new Map([
        [FINDING, finding],
        [slotKey("description", seriesId), description],
      ]),
      [],
    );
    renderSection(session);
    const user = userEvent.setup();
    expect(screen.queryByRole("textbox", { name: "Lesion description" })).toBeNull();
    const submit = screen.getByRole("button", { name: "Submit" });
    expect(submit.hasAttribute("disabled")).toBe(false);
    await user.click(submit);
    await waitFor(() => expect(api.remove).toHaveBeenCalledTimes(1));
    expect(api.remove.mock.calls[0]?.[0]).toMatchObject({ id: description.id });
    expect(api.submit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Submitted." })).toBeTruthy());
    session.dispose();
  });

  it("offers the choice when the server moved on since the device draft", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    const server: ServerAnnotation = {
      id: uuidv7(),
      revision: 2,
      status: "draft",
      body: { choice: "normal" },
      updatedAt: new Date().toISOString(),
    };
    const draft: LocalDraft = {
      id: server.id,
      taskId: "finding",
      target: section.target,
      base: 1,
      body: { choice: "lesion" },
      savedAt: new Date().toISOString(),
    };
    session.load(slotsOf(manifest, [section]), new Map([[FINDING, server]]), [draft]);
    const { container } = renderSection(session);
    const user = userEvent.setup();

    const card = container.querySelector('[data-guide="annotation-conflict"]') as HTMLElement;
    expect(card.textContent).toContain("changed in another tab or on another device");
    // The reader's answer is in the field, locked; the saved one is shown beside it.
    const saved = within(card).getByRole("radiogroup", { name: "Saved answer" });
    expect(within(saved).getByRole("radio", { name: /Normal/ })).toHaveProperty("checked", true);
    const radios = screen.getAllByRole("radio", { name: /Lesion/ });
    expect(radios[0]).toHaveProperty("checked", true);
    expect(radios[0]).toHaveProperty("disabled", true);
    expect(screen.getByText("Choose which version to keep.")).toBeTruthy();
    await expectNoAxeViolations();

    await user.click(within(card).getByRole("button", { name: "Keep my answer" }));
    await waitFor(() => expect(api.revise).toHaveBeenCalledTimes(1));
    expect(api.revise.mock.calls[0]?.[1]).toMatchObject({ revision: 2 });
    expect(api.revise.mock.calls[0]?.[2]).toEqual({ choice: "lesion" });
    await waitFor(() =>
      expect(container.querySelector('[data-guide="annotation-conflict"]')).toBeNull(),
    );
    session.dispose();
  });

  it("lists processor proposals: use one as the reader's answer, or review it", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    session.load(slotsOf(manifest, [section]), new Map(), []);
    const proposalId = uuidv7();
    const proposal = {
      row: {
        id: proposalId,
        task: "finding@1",
        target: section.target,
        status: "proposal",
        deletedAt: null,
        provenance: { actor: { kind: "processor", id: "classifier", version: "2.0.0" } },
      },
      body: { choice: "lesion" },
    } as unknown as OpenedAnnotation;
    const onVerdict = vi.fn<OnVerdict>(async () => "sent");
    renderSection(session, { annotations: [proposal], canReview: true, onVerdict });
    const user = userEvent.setup();

    const item = screen.getByText("Processor classifier 2.0.0").closest("li") as HTMLElement;
    expect(within(item).getByText("Proposal")).toBeTruthy();
    await expectNoAxeViolations();
    await user.click(within(item).getByRole("button", { name: "Use this answer" }));
    expect(session.get(FINDING)?.value).toEqual({ choice: "lesion" });
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    const finding = api.create.mock.calls.find((call) => call[0].taskId === "finding");
    expect(finding?.[4]).toEqual([proposalId]);

    await user.click(within(item).getByRole("button", { name: "Accept" }));
    await user.click(await screen.findByRole("button", { name: "Accept", hidden: false }));
    await waitFor(() => expect(onVerdict).toHaveBeenCalledWith(proposal, "accepted"));
    session.dispose();
  });

  it("folds a decided proposal to one line; Change reopens it for another verdict", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    session.load(slotsOf(manifest, [section]), new Map(), []);
    const proposal = {
      row: {
        id: uuidv7(),
        task: "finding@1",
        target: section.target,
        status: "accepted",
        deletedAt: null,
        provenance: { actor: { kind: "processor", id: "classifier", version: "2.0.0" } },
      },
      body: { choice: "lesion" },
    } as unknown as OpenedAnnotation;
    const onVerdict = vi.fn<OnVerdict>(async () => "sent");
    renderSection(session, { annotations: [proposal], canReview: true, onVerdict });
    const user = userEvent.setup();

    const item = screen.getByText("Processor classifier 2.0.0").closest("li") as HTMLElement;
    expect(item.dataset.collapsed).toBeDefined();
    expect(within(item).getByText("Accepted")).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Use this answer" })).toBeNull();
    expect(within(item).queryByRole("button", { name: "Reject" })).toBeNull();
    await expectNoAxeViolations();

    await user.click(within(item).getByRole("button", { name: "Change" }));
    const open = screen.getByText("Processor classifier 2.0.0").closest("li") as HTMLElement;
    expect(open.dataset.collapsed).toBeUndefined();
    // Decided: the reader no longer takes it over, but a reviewer can turn the verdict.
    expect(within(open).queryByRole("button", { name: "Use this answer" })).toBeNull();
    await user.click(within(open).getByRole("button", { name: "Reject" }));
    await user.click(await screen.findByRole("button", { name: "Reject", hidden: false }));
    await waitFor(() => expect(onVerdict).toHaveBeenCalledWith(proposal, "rejected"));
    session.dispose();
  });

  it("shows a proposal that does not verify as such, and it cannot be accepted (M2)", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    session.load(slotsOf(manifest, [section]), new Map(), []);
    // What the worker returns for a payload the server sealed to the epoch key itself.
    const injected = {
      row: {
        id: uuidv7(),
        task: "finding@1",
        target: section.target,
        status: "proposal",
        deletedAt: null,
        provenance: { actor: { kind: "processor", id: "classifier", version: "2.0.0" } },
      },
      error: "authentication-failed",
    } as unknown as OpenedAnnotation;
    renderSection(session, {
      annotations: [injected],
      canReview: true,
      onVerdict: vi.fn<OnVerdict>(),
    });
    const item = screen.getByText("Processor classifier 2.0.0").closest("li") as HTMLElement;
    expect(within(item).getByText(/cannot be decrypted or verified/)).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Accept" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(within(item).getByRole("button", { name: "Use this answer" })).toHaveProperty(
      "disabled",
      true,
    );
    await expectNoAxeViolations();
    session.dispose();
  });
});
