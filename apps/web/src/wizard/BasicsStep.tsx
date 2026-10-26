/**
 * Step 1, basics (spec §11 step 2): the project's public fields, its encrypted protocol and
 * notes, its banner image, its sites, and the manifest settings (retention period, ethics approval reference, how
 * answers are submitted).
 * The text fields autosave (`basics.ts`): there is no Save button.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { uuidv7 } from "@yggdrasil/crypto";
import {
  Button,
  Checkbox,
  IconButton,
  NumberField,
  Radio,
  RadioGroup,
  TextArea,
  TextField,
} from "@yggdrasil/ui";
import {
  DEFAULT_PSEUDONYM_PATTERN,
  type PatternProblem,
  parsePattern,
  previewPseudonym,
} from "@yggdrasil/upload/pseudonym";
import { isTransient } from "@yggdrasil/upload/retry";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState, useSyncExternalStore } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError, api, type Schemas, unwrap } from "../api/client.ts";
import { useAutosave } from "../autosave.ts";
import { keyWorker, toBase64 } from "../crypto/keys.ts";
import {
  asText,
  type EncryptedText,
  openedQuery,
  type Project,
  projectKeysQuery,
  sitesQuery,
} from "../projects/data.ts";
import { BannerEditor } from "./BannerEditor.tsx";
import { BasicsAutosave, type BasicsBackend, type FieldState } from "./basics.ts";
import { editManifest, parseManifest } from "./manifest.ts";
import { Failure, Notice, Section, type WizardState } from "./parts.tsx";

const messages = defineMessages({
  publicTitle: { id: "wizard.basics.publicTitle", defaultMessage: "Public details" },
  publicText: {
    id: "wizard.basics.publicText",
    defaultMessage: "The title and summary are plaintext: the server and its operator see them.",
  },
  title: { id: "wizard.basics.title", defaultMessage: "Title" },
  summary: { id: "wizard.basics.summary", defaultMessage: "Public summary" },
  saving: { id: "wizard.basics.saving", defaultMessage: "Saving…" },
  saved: { id: "wizard.basics.saved", defaultMessage: "All changes saved." },
  savedLocally: { id: "wizard.basics.savedLocally", defaultMessage: "Saved on this device." },
  unsaved: { id: "wizard.basics.unsaved", defaultMessage: "Unsaved changes." },
  offline: {
    id: "wizard.basics.offline",
    defaultMessage: "Cannot reach the server. Changes are kept on this device and saved later.",
  },
  titleRequired: {
    id: "wizard.basics.titleRequired",
    defaultMessage: "A title is required: the saved one stays until you type one.",
  },
  privateTitle: { id: "wizard.basics.privateTitle", defaultMessage: "Protocol and notes" },
  privateText: {
    id: "wizard.basics.privateText",
    defaultMessage: "Encrypted with the project key: only members read them.",
  },
  privateLater: {
    id: "wizard.basics.privateLater",
    defaultMessage:
      "Available once the project key exists and your app holds it (step Declarations and keys).",
  },
  protocol: { id: "wizard.basics.protocol", defaultMessage: "Protocol" },
  notes: { id: "wizard.basics.notes", defaultMessage: "Notes" },
  decrypting: { id: "wizard.basics.decrypting", defaultMessage: "Decrypting…" },
  sitesTitle: { id: "wizard.basics.sitesTitle", defaultMessage: "Sites" },
  sitesText: {
    id: "wizard.basics.sitesText",
    defaultMessage:
      "Centres that contribute data. Every upload names its site, so the first version needs at least one. Members can be limited to one site; site names are plaintext. Sites are saved as soon as you add or remove them, and need no new manifest version.",
  },
  noSites: {
    id: "wizard.basics.noSites",
    defaultMessage: "No sites yet. Add at least one before publishing.",
  },
  siteName: { id: "wizard.basics.siteName", defaultMessage: "New site" },
  addSite: { id: "wizard.basics.addSite", defaultMessage: "Add site" },
  settingsTitle: { id: "wizard.basics.settingsTitle", defaultMessage: "Retention and ethics" },
  settingsText: {
    id: "wizard.basics.settingsText",
    defaultMessage:
      "Part of the manifest, which is plaintext: the server and processors read it. Saved in your draft as you type.",
  },
  retention: { id: "wizard.basics.retention", defaultMessage: "Retention period (months)" },
  retentionText: {
    id: "wizard.basics.retentionText",
    defaultMessage: "How long data is kept after the project ends; 1 to 1200 months.",
  },
  ethics: { id: "wizard.basics.ethics", defaultMessage: "Ethics approval reference" },
  submissionTitle: { id: "wizard.basics.submissionTitle", defaultMessage: "Submission" },
  submission: { id: "wizard.basics.submission", defaultMessage: "How answers are submitted" },
  submissionAuto: {
    id: "wizard.basics.submissionAuto",
    defaultMessage: "Automatic: each answer is submitted as soon as it is complete and valid.",
  },
  submissionExplicit: {
    id: "wizard.basics.submissionExplicit",
    defaultMessage:
      "On leaving: answers are submitted when the reader leaves annotation mode or the item. For blinded multi-reader studies, since readers see others' answers only after they submit theirs.",
  },
  submissionText: {
    id: "wizard.basics.submissionText",
    defaultMessage:
      "Either way answers save as readers work. A reader who edits a submitted answer revises it.",
  },
  processLogTitle: { id: "wizard.basics.processLogTitle", defaultMessage: "Process log" },
  processLog: { id: "wizard.basics.processLog", defaultMessage: "What readers' browsers record" },
  processLogText: {
    id: "wizard.basics.processLogText",
    defaultMessage:
      "How readers annotate, for research on the annotation process: encrypted like annotations, exported with them. IDs, counts and times only, never answers or image content.",
  },
  processLogFull: {
    id: "wizard.basics.processLogFull",
    defaultMessage:
      "Full: every event (items, active and idle time, navigation, tools, strokes, edits, undo, guidelines, AI tools) and a summary per item.",
  },
  processLogAggregate: {
    id: "wizard.basics.processLogAggregate",
    defaultMessage: "Summaries: per item, the active time and how many events of each kind.",
  },
  processLogOff: { id: "wizard.basics.processLogOff", defaultMessage: "Off: nothing is recorded." },
  pseudonymsTitle: { id: "wizard.basics.pseudonymsTitle", defaultMessage: "Pseudonyms" },
  pseudonymsText: {
    id: "wizard.basics.pseudonymsText",
    defaultMessage:
      "Sites may type each patient's pseudonym at upload. Those left empty are generated from this pattern, pre-filled and editable. Never put patient data in it.",
  },
  pattern: { id: "wizard.basics.pattern", defaultMessage: "Pseudonym pattern" },
  patternText: {
    id: "wizard.basics.patternText",
    defaultMessage:
      "'{site}' is the site's name in capitals without spaces or accents (at most 16 characters); '{n}' is the next number, '{n:4}' the same with four digits. Include '{site}' when several sites upload: members limited to one site cannot see the others' pseudonyms. Empty: '{site}-{n:4}'.",
  },
  patternCounter: {
    id: "wizard.basics.patternCounter",
    defaultMessage: "Use exactly one counter: '{n}' or '{n:4}'.",
  },
  patternToken: {
    id: "wizard.basics.patternToken",
    defaultMessage: "Braces take only '{site}', '{n}' and '{n:1}' to '{n:9}'.",
  },
  patternCharacters: {
    id: "wizard.basics.patternCharacters",
    defaultMessage: "No \\, ^, = or spaces at either end: pseudonyms must stay DICOM values.",
  },
  patternLength: {
    id: "wizard.basics.patternLength",
    defaultMessage: "Pseudonyms take at most 64 characters, the site's code included.",
  },
  textTitle: { id: "wizard.basics.textTitle", defaultMessage: "Manifest text" },
  textPlain: {
    id: "wizard.basics.textPlain",
    defaultMessage:
      "By default the manifest is plaintext: the server and processors read the names of modalities, sequences, timepoints, fields, tasks, options and labels, and the guidelines.",
  },
  encryptText: {
    id: "wizard.basics.encryptText",
    defaultMessage: "Encrypt names and guidelines with the project key",
  },
  encryptTextHelp: {
    id: "wizard.basics.encryptTextHelp",
    defaultMessage:
      "Encrypted when the manifest is published. The server, the admin console and processors with per-job access then see only IDs, so per-label progress shows IDs to them.",
  },
});

const removeSiteMessage = defineMessage<{ name: string }>({
  id: "wizard.basics.removeSite",
  defaultMessage: "Remove {name}",
});

const notSaved = defineMessage<{ code: string }>({
  id: "wizard.basics.notSaved",
  defaultMessage: "Not saved ({code}).",
});

const path = (projectId: string) => ({ params: { path: { project_id: projectId } } });

/** The Basics fields through the API (sealing the protocol and notes) and the draft store. */
function basicsBackend(
  queryClient: ReturnType<typeof useQueryClient>,
  projectId: string,
): BasicsBackend {
  const patch = async (body: Schemas["UpdateProject"]) => {
    const updated = unwrap(
      await api.PATCH("/v1/projects/{project_id}", { ...path(projectId), body }),
    );
    queryClient.setQueryData(["projects", projectId], updated);
    return updated;
  };
  return {
    loadLocal: () => keyWorker().loadDraft("basics", projectId),
    saveLocal: (text) => keyWorker().saveDraft("basics", projectId, text),
    deleteLocal: () => keyWorker().deleteDraft("basics", projectId),
    async save(field, value) {
      if (field === "title" || field === "summary") {
        return (await patch({ [field]: value }))[field];
      }
      let stored: Schemas["EncryptedText"] | null = null;
      if (value.trim()) {
        const id = uuidv7();
        const sealed = await keyWorker().sealSmall(
          projectId,
          { context: { type: "project-text" }, objectId: id },
          new TextEncoder().encode(value),
        );
        stored = { enc: toBase64(sealed.sealed), id, epoch: sealed.epoch };
      }
      return (await patch({ [field]: stored }))[field]?.id ?? "";
    },
    retryable: (error) =>
      isTransient(error) || !(error instanceof ApiError) || error.status === 401,
    code: (error) =>
      isTransient(error)
        ? "offline"
        : error instanceof ApiError
          ? error.slug || `http-${error.status}`
          : "error",
  };
}

/** How far a section's fields are saved, worst first. */
function AutosaveState({ fields }: { fields: readonly (FieldState | undefined)[] }) {
  const intl = useIntl();
  const states = fields.filter((state): state is FieldState => state !== undefined);
  let text: string | null = null;
  const failed = states.find((s) => s.error && s.error !== "offline");
  if (failed?.error === "title-required") text = intl.formatMessage(messages.titleRequired);
  else if (failed?.error) text = intl.formatMessage(notSaved, { code: failed.error });
  else if (states.some((s) => s.error === "offline")) text = intl.formatMessage(messages.offline);
  else if (states.some((s) => s.saving)) text = intl.formatMessage(messages.saving);
  else if (states.some((s) => s.dirty)) {
    text = intl.formatMessage(
      states.filter((s) => s.dirty).every((s) => s.local)
        ? messages.savedLocally
        : messages.unsaved,
    );
  } else if (states.length > 0) text = intl.formatMessage(messages.saved);
  return (
    <p
      role="status"
      aria-live="polite"
      className="text-xs text-fg-muted"
      data-guide="autosave-state"
    >
      {text}
    </p>
  );
}

function useFields(store: BasicsAutosave) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

function PublicDetails({ project, store }: { project: Project; store: BasicsAutosave }) {
  const intl = useIntl();
  const fields = useFields(store);
  useEffect(() => {
    store.init("title", project.title, project.title);
    store.init("summary", project.summary, project.summary);
  }, [store, project.title, project.summary]);
  const title = fields.get("title");
  const summary = fields.get("summary");
  return (
    <Section title={intl.formatMessage(messages.publicTitle)} guide="wizard-public">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.publicText} />
      </p>
      <TextField
        label={intl.formatMessage(messages.title)}
        value={title?.value ?? project.title}
        onChange={(value) => store.change("title", value)}
        isDisabled={!title}
        isRequired
        maxLength={200}
      />
      <TextArea
        label={intl.formatMessage(messages.summary)}
        value={summary?.value ?? project.summary}
        onChange={(value) => store.change("summary", value)}
        isDisabled={!summary}
        maxLength={2000}
      />
      <AutosaveState fields={[title, summary]} />
    </Section>
  );
}

/** The protocol or notes, starting from the decrypted text of `value`. */
function PrivateField({
  project,
  store,
  field,
  value,
}: {
  project: Project;
  store: BasicsAutosave;
  field: "protocol" | "notes";
  value: EncryptedText | null;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(messages[field]);
  if (!value) return <PrivateText store={store} field={field} initial="" base="" label={label} />;
  return <OpenedField project={project} store={store} field={field} value={value} label={label} />;
}

function OpenedField({
  project,
  store,
  field,
  value,
  label,
}: {
  project: Project;
  store: BasicsAutosave;
  field: "protocol" | "notes";
  value: EncryptedText;
  label: string;
}) {
  const opened = useQuery(openedQuery(project.id, value, "project-text"));
  if (opened.isError) return <Failure error={opened.error} />;
  if (!opened.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.decrypting} />
      </p>
    );
  }
  return (
    <PrivateText
      store={store}
      field={field}
      initial={asText(opened.data) ?? ""}
      base={value.id}
      label={label}
    />
  );
}

function PrivateText({
  store,
  field,
  initial,
  base,
  label,
}: {
  store: BasicsAutosave;
  field: "protocol" | "notes";
  initial: string;
  base: string;
  label: string;
}) {
  const fields = useFields(store);
  useEffect(() => store.init(field, initial, base), [store, field, initial, base]);
  const state = fields.get(field);
  return (
    <div className="flex flex-col gap-2" data-guide={`wizard-${field}`}>
      <TextArea
        label={label}
        value={state?.value ?? initial}
        onChange={(text) => store.change(field, text)}
        isDisabled={!state}
      />
    </div>
  );
}

function PrivateDetails({ project, store }: { project: Project; store: BasicsAutosave }) {
  const intl = useIntl();
  const fields = useFields(store);
  const keys = useQuery({ ...projectKeysQuery(project.id), enabled: project.epoch > 0 });
  const holdsKey = !!keys.data?.epochs.includes(project.epoch);
  return (
    <Section title={intl.formatMessage(messages.privateTitle)} guide="wizard-private">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.privateText} />
      </p>
      <Failure error={keys.error} />
      {holdsKey ? (
        <>
          <PrivateField project={project} store={store} field="protocol" value={project.protocol} />
          <PrivateField project={project} store={store} field="notes" value={project.notes} />
          <AutosaveState fields={[fields.get("protocol"), fields.get("notes")]} />
        </>
      ) : (
        <Notice>
          <FormattedMessage {...messages.privateLater} />
        </Notice>
      )}
    </Section>
  );
}

function Sites({ project }: { project: Project }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const sites = useQuery(sitesQuery(project.id));
  const [name, setName] = useState("");
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: sitesQuery(project.id).queryKey });
  const add = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/projects/{project_id}/sites", {
          ...path(project.id),
          body: { name: name.trim() },
        }),
      ),
    onSuccess: async () => {
      setName("");
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: async (siteId: string) =>
      unwrap(
        await api.DELETE("/v1/projects/{project_id}/sites/{site_id}", {
          params: { path: { project_id: project.id, site_id: siteId } },
        }),
      ),
    onSuccess: refresh,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) add.mutate();
  };
  return (
    <Section title={intl.formatMessage(messages.sitesTitle)} guide="wizard-sites">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.sitesText} />
      </p>
      <Failure error={sites.error ?? remove.error} />
      {sites.data?.length === 0 && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noSites} />
        </p>
      )}
      {!!sites.data?.length && (
        <ul className="flex flex-col gap-1">
          {sites.data.map((site) => (
            <li key={site.id} className="flex items-center gap-2 text-sm" data-guide="wizard-site">
              <span className="flex-1">{site.name}</span>
              <IconButton
                icon={Trash2}
                label={intl.formatMessage(removeSiteMessage, { name: site.name })}
                onPress={() => remove.mutate(site.id)}
              />
            </li>
          ))}
        </ul>
      )}
      <Form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <TextField
          label={intl.formatMessage(messages.siteName)}
          value={name}
          onChange={setName}
          maxLength={200}
          className="min-w-48 flex-1"
        />
        <Button type="submit" isPending={add.isPending}>
          <Plus aria-hidden />
          <FormattedMessage {...messages.addSite} />
        </Button>
      </Form>
      <Failure error={add.error} />
    </Section>
  );
}

function Settings({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const manifest = parseManifest(wizard.text);
  const settings = (manifest?.settings ?? {}) as Record<string, unknown>;
  const retention =
    typeof settings.retentionMonths === "number" ? settings.retentionMonths : Number.NaN;
  const ethics = typeof settings.ethicsReference === "string" ? settings.ethicsReference : "";
  const encryptedEthics = typeof settings.ethicsReference === "object";
  const submission = settings.submission === "explicit" ? "explicit" : "auto";
  const processLog =
    settings.processLog === "off" || settings.processLog === "aggregate"
      ? settings.processLog
      : "full";
  const setSetting = (
    key: "retentionMonths" | "ethicsReference" | "submission" | "processLog",
    value: unknown,
  ) =>
    wizard.setText(
      editManifest(wizard.text, (draft) => {
        const next = { ...((draft.settings as Record<string, unknown> | undefined) ?? {}) };
        if (value === undefined) delete next[key];
        else next[key] = value;
        if (Object.keys(next).length > 0) draft.settings = next;
        else delete draft.settings;
      }),
    );
  return (
    <>
      <Section title={intl.formatMessage(messages.settingsTitle)} guide="wizard-settings">
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.settingsText} />
        </p>
        <NumberField
          label={intl.formatMessage(messages.retention)}
          description={intl.formatMessage(messages.retentionText)}
          value={retention}
          onChange={(value) =>
            setSetting("retentionMonths", Number.isNaN(value) ? undefined : value)
          }
          minValue={1}
          maxValue={1200}
          step={1}
          isDisabled={wizard.readOnly}
        />
        <TextField
          label={intl.formatMessage(messages.ethics)}
          value={ethics}
          onChange={(value) => setSetting("ethicsReference", value || undefined)}
          maxLength={200}
          isDisabled={wizard.readOnly || encryptedEthics}
        />
      </Section>
      <Section title={intl.formatMessage(messages.submissionTitle)} guide="wizard-submission">
        <RadioGroup
          label={intl.formatMessage(messages.submission)}
          description={intl.formatMessage(messages.submissionText)}
          value={submission}
          // Automatic is the default: the manifest names only the explicit mode.
          onChange={(value) => setSetting("submission", value === "explicit" ? value : undefined)}
          isDisabled={wizard.readOnly}
          data-guide="wizard-submission-mode"
        >
          <Radio value="auto">{intl.formatMessage(messages.submissionAuto)}</Radio>
          <Radio value="explicit">{intl.formatMessage(messages.submissionExplicit)}</Radio>
        </RadioGroup>
      </Section>
      <Section title={intl.formatMessage(messages.processLogTitle)} guide="wizard-process-log">
        <RadioGroup
          label={intl.formatMessage(messages.processLog)}
          description={intl.formatMessage(messages.processLogText)}
          value={processLog}
          // Full is the default: the manifest names only the others.
          onChange={(value) => setSetting("processLog", value === "full" ? undefined : value)}
          isDisabled={wizard.readOnly}
          data-guide="wizard-process-log-level"
        >
          <Radio value="full">{intl.formatMessage(messages.processLogFull)}</Radio>
          <Radio value="aggregate">{intl.formatMessage(messages.processLogAggregate)}</Radio>
          <Radio value="off">{intl.formatMessage(messages.processLogOff)}</Radio>
        </RadioGroup>
      </Section>
    </>
  );
}

const patternProblems: Record<PatternProblem, keyof typeof messages> = {
  counter: "patternCounter",
  token: "patternToken",
  characters: "patternCharacters",
  length: "patternLength",
};

const patternPreview = defineMessage<{ site: string; first: string }>({
  id: "wizard.basics.patternPreview",
  defaultMessage: "First pseudonym at {site}: {first}",
});

const patternPreviewNoSite = defineMessage<{ first: string }>({
  id: "wizard.basics.patternPreviewNoSite",
  defaultMessage: "First pseudonym: {first}",
});

/** The pattern of generated pseudonyms (`settings.pseudonymPattern`), with a live preview. */
function Pseudonyms({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const sites = useQuery(sitesQuery(wizard.project.id));
  const manifest = parseManifest(wizard.text);
  const settings = (manifest?.settings ?? {}) as Record<string, unknown>;
  const pattern = typeof settings.pseudonymPattern === "string" ? settings.pseudonymPattern : "";
  const parsed = parsePattern(pattern || DEFAULT_PSEUDONYM_PATTERN);
  const site = sites.data?.[0]?.name;
  const first = previewPseudonym(pattern || DEFAULT_PSEUDONYM_PATTERN, site ?? "");
  // A site's code can make a pseudonym longer than the pattern: DICOM takes 64 characters.
  const problem =
    typeof parsed === "string" ? parsed : (first?.length ?? 0) > 64 ? "length" : undefined;
  const setPattern = (value: string) =>
    wizard.setText(
      editManifest(wizard.text, (draft) => {
        const next = { ...((draft.settings as Record<string, unknown> | undefined) ?? {}) };
        if (value === "") delete next.pseudonymPattern;
        else next.pseudonymPattern = value;
        if (Object.keys(next).length > 0) draft.settings = next;
        else delete draft.settings;
      }),
    );
  return (
    <Section title={intl.formatMessage(messages.pseudonymsTitle)} guide="wizard-pseudonyms">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.pseudonymsText} />
      </p>
      <TextField
        label={intl.formatMessage(messages.pattern)}
        description={intl.formatMessage(messages.patternText)}
        value={pattern}
        placeholder={DEFAULT_PSEUDONYM_PATTERN}
        onChange={setPattern}
        maxLength={64}
        isInvalid={!!problem}
        errorMessage={problem && intl.formatMessage(messages[patternProblems[problem]])}
        isDisabled={wizard.readOnly}
        mono
        data-guide="wizard-pseudonym-pattern"
      />
      {first && (
        <p className="text-sm" role="status" data-guide="wizard-pseudonym-preview">
          {site
            ? intl.formatMessage(patternPreview, { site, first })
            : intl.formatMessage(patternPreviewNoSite, { first })}
        </p>
      )}
    </Section>
  );
}

/** The project-level switch that encrypts the manifest's names and guidelines when published. */
function ManifestText({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  return (
    <Section title={intl.formatMessage(messages.textTitle)} guide="wizard-manifest-text">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.textPlain} />
      </p>
      <Checkbox
        isSelected={wizard.encryptText}
        onChange={wizard.setEncryptText}
        isDisabled={wizard.readOnly}
        data-guide="encrypt-text"
      >
        <FormattedMessage {...messages.encryptText} />
      </Checkbox>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.encryptTextHelp} />
      </p>
    </Section>
  );
}

/** The step's autosave of its text, alive while the step is (a Lock unmounts it). */
function useBasicsAutosave(projectId: string): BasicsAutosave {
  const queryClient = useQueryClient();
  const [store] = useState(() => new BasicsAutosave(basicsBackend(queryClient, projectId)));
  useAutosave([store]);
  // Leaving the step: save what is pending now.
  useEffect(() => () => void store.flush(), [store]);
  return store;
}

export function BasicsStep({ wizard }: { wizard: WizardState }) {
  const store = useBasicsAutosave(wizard.project.id);
  return (
    <div className="flex flex-col gap-4">
      <PublicDetails project={wizard.project} store={store} />
      <PrivateDetails project={wizard.project} store={store} />
      <BannerEditor project={wizard.project} />
      <Sites project={wizard.project} />
      <Settings wizard={wizard} />
      <Pseudonyms wizard={wizard} />
      <ManifestText wizard={wizard} />
    </div>
  );
}
