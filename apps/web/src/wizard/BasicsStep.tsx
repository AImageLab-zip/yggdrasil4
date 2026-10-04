/**
 * Step 1, basics (spec §11 step 2): the project's public fields, its encrypted protocol and
 * notes, its sites, and the manifest settings (retention period, ethics approval reference).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { uuidv7 } from "@yggdrasil/crypto";
import { Button, Checkbox, IconButton, NumberField, TextArea, TextField } from "@yggdrasil/ui";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { keyWorker, toBase64 } from "../crypto/keys.ts";
import {
  asText,
  type EncryptedText,
  openedQuery,
  type Project,
  projectKeysQuery,
  sitesQuery,
} from "../projects/data.ts";
import { toasts } from "../toasts.ts";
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
  save: { id: "wizard.basics.save", defaultMessage: "Save" },
  saved: { id: "wizard.basics.saved", defaultMessage: "Saved" },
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
      "Centres that contribute data. Members can be limited to one site; site names are plaintext.",
  },
  noSites: { id: "wizard.basics.noSites", defaultMessage: "No sites yet." },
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
  readOnly: {
    id: "wizard.basics.readOnly",
    defaultMessage: "The manifest is published; changing it after publishing is not available yet.",
  },
});

const removeSiteMessage = defineMessage<{ name: string }>({
  id: "wizard.basics.removeSite",
  defaultMessage: "Remove {name}",
});

const path = (projectId: string) => ({ params: { path: { project_id: projectId } } });

function PublicDetails({ project }: { project: Project }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(project.title);
  const [summary, setSummary] = useState(project.summary);
  const save = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.PATCH("/v1/projects/{project_id}", {
          ...path(project.id),
          body: { title, summary },
        }),
      ),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["projects", project.id], updated);
      toasts.add({ title: intl.formatMessage(messages.saved), tone: "ok" }, { timeout: 3000 });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <Section title={intl.formatMessage(messages.publicTitle)} guide="wizard-public">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.publicText} />
      </p>
      <Form onSubmit={submit} className="flex flex-col gap-3">
        <TextField
          label={intl.formatMessage(messages.title)}
          value={title}
          onChange={setTitle}
          isRequired
          maxLength={200}
        />
        <TextArea
          label={intl.formatMessage(messages.summary)}
          value={summary}
          onChange={setSummary}
          maxLength={2000}
        />
        <Failure error={save.error} />
        <Button type="submit" className="self-start" isPending={save.isPending}>
          <FormattedMessage {...messages.save} />
        </Button>
      </Form>
    </Section>
  );
}

/** A form for the protocol or notes, starting from the decrypted text of `value`. */
function PrivateField({
  project,
  field,
  value,
}: {
  project: Project;
  field: "protocol" | "notes";
  value: EncryptedText | null;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(messages[field]);
  if (!value) return <PrivateForm project={project} field={field} initial="" label={label} />;
  return <OpenedField project={project} field={field} value={value} label={label} />;
}

function OpenedField({
  project,
  field,
  value,
  label,
}: {
  project: Project;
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
    <PrivateForm
      project={project}
      field={field}
      initial={asText(opened.data) ?? ""}
      label={label}
    />
  );
}

function PrivateForm({
  project,
  field,
  initial,
  label,
}: {
  project: Project;
  field: "protocol" | "notes";
  initial: string;
  label: string;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [text, setText] = useState(initial);
  const save = useMutation({
    mutationFn: async () => {
      let stored: Schemas["EncryptedText"] | null = null;
      if (text.trim()) {
        const id = uuidv7();
        const sealed = await keyWorker().sealSmall(
          project.id,
          { type: "project-text", objectId: id },
          new TextEncoder().encode(text),
        );
        stored = { enc: toBase64(sealed.sealed), id, epoch: sealed.epoch };
      }
      return unwrap(
        await api.PATCH("/v1/projects/{project_id}", {
          ...path(project.id),
          body: { [field]: stored },
        }),
      );
    },
    onSuccess: async (updated) => {
      queryClient.setQueryData(["projects", project.id], updated);
      toasts.add({ title: intl.formatMessage(messages.saved), tone: "ok" }, { timeout: 3000 });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <Form onSubmit={submit} className="flex flex-col gap-2" data-guide={`wizard-${field}`}>
      <TextArea label={label} value={text} onChange={setText} />
      <Failure error={save.error} />
      <Button type="submit" className="self-start" isPending={save.isPending}>
        <FormattedMessage {...messages.save} />
      </Button>
    </Form>
  );
}

function PrivateDetails({ project }: { project: Project }) {
  const intl = useIntl();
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
          <PrivateField project={project} field="protocol" value={project.protocol} />
          <PrivateField project={project} field="notes" value={project.notes} />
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
  const setSetting = (key: "retentionMonths" | "ethicsReference", value: unknown) =>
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
    <Section title={intl.formatMessage(messages.settingsTitle)} guide="wizard-settings">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.settingsText} />
      </p>
      {wizard.published && (
        <Notice>
          <FormattedMessage {...messages.readOnly} />
        </Notice>
      )}
      <NumberField
        label={intl.formatMessage(messages.retention)}
        description={intl.formatMessage(messages.retentionText)}
        value={retention}
        onChange={(value) => setSetting("retentionMonths", Number.isNaN(value) ? undefined : value)}
        minValue={1}
        maxValue={1200}
        step={1}
        isDisabled={wizard.published}
      />
      <TextField
        label={intl.formatMessage(messages.ethics)}
        value={ethics}
        onChange={(value) => setSetting("ethicsReference", value || undefined)}
        maxLength={200}
        isDisabled={wizard.published || encryptedEthics}
      />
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
        isDisabled={wizard.published}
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

export function BasicsStep({ wizard }: { wizard: WizardState }) {
  return (
    <div className="flex flex-col gap-4">
      <PublicDetails project={wizard.project} />
      <PrivateDetails project={wizard.project} />
      <Sites project={wizard.project} />
      <Settings wizard={wizard} />
      <ManifestText wizard={wizard} />
    </div>
  );
}
