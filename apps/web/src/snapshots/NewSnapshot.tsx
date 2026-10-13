/**
 * A new dataset snapshot (WP-96): its name and notes, whether the recorded consensus replaces
 * the readers' annotations it combines, and which statuses it takes. The form autosaves to the
 * device draft (`form.ts`); making the snapshot works out every object of the project, seals the
 * name and notes, posts the entries and signs the statement (`api.ts`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, ProgressBar, TextArea, TextField } from "@yggdrasil/ui";
import { Camera } from "lucide-react";
import { useEffect, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { type Project, projectKeysQuery } from "../projects/data.ts";
import { createSnapshot, EmptySnapshot, type MadeSnapshot, type SnapshotProgress } from "./api.ts";
import {
  clearSnapshotForm,
  EMPTY_SNAPSHOT_FORM,
  loadSnapshotForm,
  type SnapshotForm,
  useSnapshotFormAutosave,
} from "./form.ts";

const messages = defineMessages({
  title: { id: "snapshots.new.title", defaultMessage: "New snapshot" },
  name: { id: "snapshots.new.name", defaultMessage: "Name" },
  nameHelp: {
    id: "snapshots.new.nameHelp",
    defaultMessage: "For example v1.0. Encrypted: only members read it.",
  },
  notes: { id: "snapshots.new.notes", defaultMessage: "Notes" },
  consensus: {
    id: "snapshots.new.consensus",
    defaultMessage: "Apply the consensus: where one is recorded, it replaces the readers' answers",
  },
  acceptedOnly: {
    id: "snapshots.new.acceptedOnly",
    defaultMessage: "Accepted annotations only (otherwise submitted and accepted)",
  },
  scope: {
    id: "snapshots.new.scope",
    defaultMessage:
      "Takes every patient, study, series and image of the project, and each annotation at its current revision. Later edits do not change it.",
  },
  loadingIndex: {
    id: "snapshots.new.loadingIndex",
    defaultMessage: "Decrypting the project index…",
  },
  make: { id: "snapshots.new.make", defaultMessage: "Make the snapshot" },
  empty: {
    id: "snapshots.new.empty",
    defaultMessage: "The project holds nothing to snapshot yet.",
  },
  noName: { id: "snapshots.new.noName", defaultMessage: "Give the snapshot a name." },
});

const madeMessage = defineMessage<{ name: string; count: number }>({
  id: "snapshots.new.made",
  defaultMessage: "Snapshot {name} sealed with {count, plural, one {# object} other {# objects}}.",
});
const leftOutMessage = defineMessage<{ count: number }>({
  id: "snapshots.new.leftOut",
  defaultMessage:
    "{count, plural, one {# object did not decrypt or verify and was left out.} other {# objects did not decrypt or verify and were left out.}}",
});
const phaseMessages = defineMessages({
  collect: { id: "snapshots.phase.collect", defaultMessage: "Checking the project's objects" },
  entries: { id: "snapshots.phase.entries", defaultMessage: "Listing the snapshot's objects" },
  seal: { id: "snapshots.phase.seal", defaultMessage: "Signing the snapshot" },
});

export function NewSnapshot({ project }: { project: Project }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const index = useQuery(projectIndexQuery(project.id));
  const [form, setForm] = useState<SnapshotForm>(EMPTY_SNAPSHOT_FORM);
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState<SnapshotProgress | null>(null);
  const [made, setMade] = useState<{ name: string; result: MadeSnapshot } | null>(null);
  useSnapshotFormAutosave(project.id, form, loaded);

  // The device draft, once: restored as it was left.
  useEffect(() => {
    let live = true;
    void queryClient
      .ensureQueryData(projectKeysQuery(project.id))
      .then(() => loadSnapshotForm(project.id))
      .then((stored) => {
        if (!live) return;
        if (stored) setForm(stored);
        setLoaded(true);
      })
      .catch(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, [project.id, queryClient]);

  const update = (change: Partial<SnapshotForm>) =>
    setForm((current) => ({ ...current, ...change }));
  const make = useMutation({
    mutationFn: async () => {
      if (!index.data) throw new Error("the index is not loaded");
      const name = form.name.trim();
      const result = await createSnapshot(
        queryClient,
        project.id,
        project.manifestVersion ?? 0,
        index.data,
        {
          name,
          notes: form.notes.trim(),
          consensus: form.consensus,
          acceptedOnly: form.acceptedOnly,
        },
        setProgress,
      );
      return { name, result };
    },
    onSuccess: (result) => {
      setMade(result);
      setForm(EMPTY_SNAPSHOT_FORM);
      void clearSnapshotForm(project.id).catch(() => undefined);
    },
    onSettled: () => setProgress(null),
  });

  if (!loaded) return null;
  const named = form.name.trim().length > 0;
  return (
    <section
      className="flex flex-col gap-3 rounded-control border border-line p-4"
      data-guide="snapshots-new"
    >
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...messages.title} />
      </h2>
      <p className="text-sm text-fg-muted" data-guide="snapshots-scope">
        <FormattedMessage {...messages.scope} />
      </p>
      <TextField
        label={intl.formatMessage(messages.name)}
        description={intl.formatMessage(messages.nameHelp)}
        value={form.name}
        onChange={(name) => update({ name })}
        maxLength={200}
        data-guide="snapshots-name"
      />
      <TextArea
        label={intl.formatMessage(messages.notes)}
        value={form.notes}
        onChange={(notes) => update({ notes })}
        rows={2}
      />
      <div className="flex flex-col gap-1" data-guide="snapshots-options">
        <Checkbox isSelected={form.consensus} onChange={(consensus) => update({ consensus })}>
          <FormattedMessage {...messages.consensus} />
        </Checkbox>
        <Checkbox
          isSelected={form.acceptedOnly}
          onChange={(acceptedOnly) => update({ acceptedOnly })}
        >
          <FormattedMessage {...messages.acceptedOnly} />
        </Checkbox>
      </div>
      {!index.data && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loadingIndex} />
        </p>
      )}
      {progress && (
        <ProgressBar
          label={intl.formatMessage(phaseMessages[progress.phase])}
          value={progress.total > 0 ? progress.done : undefined}
          maxValue={progress.total > 0 ? progress.total : undefined}
          isIndeterminate={progress.total === 0}
        />
      )}
      {make.error && (
        <p role="alert" className="text-sm text-error-fg">
          {make.error instanceof EmptySnapshot
            ? intl.formatMessage(messages.empty)
            : errorMessage(intl, make.error)}
        </p>
      )}
      {made && !make.isPending && (
        <div role="status" className="flex flex-col gap-1 text-sm" data-guide="snapshots-made">
          <p className="font-semibold text-ok-fg">
            {intl.formatMessage(madeMessage, {
              name: made.name,
              count: made.result.scope.inputs.length,
            })}
          </p>
          {made.result.scope.leftOut.length > 0 && (
            <p className="text-warn-fg">
              {intl.formatMessage(leftOutMessage, { count: made.result.scope.leftOut.length })}
            </p>
          )}
        </div>
      )}
      {!named && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noName} />
        </p>
      )}
      <Button
        variant="primary"
        className="self-start"
        isDisabled={!named || !index.data || make.isPending}
        isPending={make.isPending}
        onPress={() => {
          setMade(null);
          make.mutate();
        }}
        data-guide="snapshots-make"
      >
        <Camera aria-hidden />
        <FormattedMessage {...messages.make} />
      </Button>
    </section>
  );
}
