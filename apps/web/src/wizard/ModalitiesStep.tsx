/**
 * Step 4, modalities (spec §11 step 4): the project's entries as a list beside the selected one's
 * editor, and the plugin catalog grouped by category, with search (inline while there is no entry,
 * then behind "Add modality"). Per entry: its name, sequences, accepted formats, de-identification profile and options,
 * default layout and hanging protocol. Plugin and catalog text is plugin-supplied English.
 */
import { OptionsEditor } from "@yggdrasil/annotation-classification";
import { type ModalityPlugin, pluginRef } from "@yggdrasil/plugin-api";
import type { ModalityDescriptor } from "@yggdrasil/specs";
import {
  Button,
  Checkbox,
  CheckboxGroup,
  Dialog,
  DialogTrigger,
  EmptyState,
  Modal,
  Select,
  SelectItem,
  TextField,
} from "@yggdrasil/ui";
import { layoutLabel } from "@yggdrasil/viewer-shell";
import { Plus } from "lucide-react";
import { useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { registry } from "../plugins.ts";
import {
  deidDescription,
  deidName,
  formatName,
  modalityDescription,
  modalityName,
} from "../pluginText.ts";
import { ItemList, useSelectedItem } from "./ItemList.tsx";
import { IdField, ItemCard, moveItem, NameField, useText } from "./items.tsx";
import { problemsAt } from "./manifest.ts";
import {
  type DraftModality,
  dropRefs,
  freshId,
  type Named,
  readDraft,
  renamed,
  renameRefs,
  useDraft,
} from "./model.ts";
import { ProblemList } from "./ProblemList.tsx";
import { HelpTip, ReadOnly, Section, type WizardState } from "./parts.tsx";
import { WorkspacePreview } from "./preview/WorkspacePreview.tsx";

const messages = defineMessages({
  enabledTitle: { id: "wizard.modalities.enabledTitle", defaultMessage: "Project modalities" },
  enabledText: {
    id: "wizard.modalities.enabledText",
    defaultMessage:
      "Each entry is one kind of data the project collects. Tasks and required series refer to entries by ID; one plugin may serve several entries, such as CT and MRI.",
  },
  none: { id: "wizard.modalities.none", defaultMessage: "No modality yet." },
  noneNext: {
    id: "wizard.modalities.noneNext",
    defaultMessage: "Add one from the catalog; forms-only projects add Forms.",
  },
  displayName: { id: "wizard.modalities.displayName", defaultMessage: "Display name" },
  sequences: { id: "wizard.modalities.sequences", defaultMessage: "Sequences" },
  addSequence: { id: "wizard.modalities.addSequence", defaultMessage: "Add sequence" },
  formats: { id: "wizard.modalities.formats", defaultMessage: "Accepted formats" },
  formatsText: {
    id: "wizard.modalities.formatsAll",
    defaultMessage: "All ticked by default. Untick the formats this project does not take.",
  },
  profile: { id: "wizard.modalities.profile", defaultMessage: "De-identification profile" },
  options: { id: "wizard.modalities.options", defaultMessage: "De-identification options" },
  optionsText: {
    id: "wizard.modalities.optionsText",
    defaultMessage: "Keep data the profile would remove; uploaders check cleaned text at review.",
  },
  layout: { id: "wizard.modalities.layout", defaultMessage: "Default layout" },
  pluginTopic: { id: "wizard.modalities.pluginTopic", defaultMessage: "The plugin behind it" },
  hangingProtocol: {
    id: "wizard.modalities.hangingProtocol",
    defaultMessage: "Default hanging protocol",
  },
  notSet: { id: "wizard.modalities.notSet", defaultMessage: "Not set" },
  unknownPlugin: {
    id: "wizard.modalities.unknownPlugin",
    defaultMessage: "This app has no plugin for this entry; its settings are kept as they are.",
  },
  addModality: { id: "wizard.modalities.addModality", defaultMessage: "Add modality" },
  search: { id: "wizard.modalities.search", defaultMessage: "Search the catalog" },
  noMatch: { id: "wizard.modalities.noMatch", defaultMessage: "No plugin matches." },
});

const addMessage = defineMessage<{ name: string }>({
  id: "wizard.modalities.add",
  defaultMessage: "Add {name}",
});

/** The built-in volume plugin's hanging protocols' names; another plugin's show their IDs. */
const protocolNames: Readonly<Record<string, MessageDescriptor>> = defineMessages({
  single: { id: "wizard.modalities.protocol.single", defaultMessage: "One series" },
  "t1-t1c-t2-flair": {
    id: "wizard.modalities.protocol.brainMri",
    defaultMessage: "T1, T1c, T2 and FLAIR side by side",
  },
});

const pluginMessage = defineMessage<{ plugin: string }>({
  id: "wizard.modalities.plugin",
  defaultMessage: "Plugin {plugin}",
});

const categoryMessages: Readonly<Record<ModalityDescriptor["category"], MessageDescriptor>> =
  defineMessages({
    "volumetric-radiology": {
      id: "wizard.category.volumetricRadiology",
      defaultMessage: "Volumetric radiology",
    },
    "projection-radiography": {
      id: "wizard.category.projectionRadiography",
      defaultMessage: "Projection radiography and photos",
    },
    "clinical-photography": {
      id: "wizard.category.clinicalPhotography",
      defaultMessage: "Clinical photography",
    },
    "digital-pathology": { id: "wizard.category.digitalPathology", defaultMessage: "Pathology" },
    video: { id: "wizard.category.video", defaultMessage: "Video" },
    ultrasound: { id: "wizard.category.ultrasound", defaultMessage: "Ultrasound" },
    "surface-mesh": { id: "wizard.category.surfaceMesh", defaultMessage: "Surface meshes" },
    signals: { id: "wizard.category.signals", defaultMessage: "Signals" },
    ophthalmology: { id: "wizard.category.ophthalmology", defaultMessage: "Ophthalmology" },
    microscopy: { id: "wizard.category.microscopy", defaultMessage: "Microscopy" },
    forms: { id: "wizard.category.forms", defaultMessage: "Forms" },
  });

const NOT_SET = "*not-set";

/** A new entry of `plugin`: the first profile with the catalog's default options. */
function newEntry(plugin: ModalityPlugin, used: readonly string[]): DraftModality {
  const { descriptor, deid } = plugin;
  const entry: DraftModality = {
    id: freshId(descriptor.id.slice(descriptor.id.lastIndexOf(".") + 1), used),
    plugin: pluginRef(descriptor),
  };
  const profile = deid?.profiles[0];
  if (profile) {
    const options = deid.options.filter((option) => option.default).map((option) => option.id);
    entry.deid = { profile: profile.id, ...(options.length > 0 && { options }) };
  }
  return entry;
}

function EntryFields({
  entry,
  plugin,
  update,
  renameSequence,
}: {
  entry: DraftModality;
  plugin: ModalityPlugin | undefined;
  update: (change: (entry: DraftModality) => void) => void;
  renameSequence: (previous: Named[], next: Named[]) => void;
}) {
  const intl = useIntl();
  const text = useText();
  if (!plugin) {
    return (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.unknownPlugin} />
      </p>
    );
  }
  const { descriptor, deid } = plugin;
  const formats = descriptor.formats.map((format) => format.id);
  const profile = deid?.profiles.find((p) => p.id === entry.deid?.profile);
  const layouts = descriptor.layouts ?? [];
  const protocols = descriptor.hangingProtocols ?? [];
  return (
    <>
      {(descriptor.supportsSequences || entry.sequences) && (
        <OptionsEditor
          label={intl.formatMessage(messages.sequences)}
          options={entry.sequences ?? []}
          onChange={(next) => renameSequence(entry.sequences ?? [], next)}
          min={0}
          text={text}
          idPrefix="sequence"
          addLabel={intl.formatMessage(messages.addSequence)}
        />
      )}
      {formats.length > 0 && (
        <CheckboxGroup
          label={intl.formatMessage(messages.formats)}
          description={intl.formatMessage(messages.formatsText)}
          value={entry.formats ?? formats}
          onChange={(picked) =>
            // At least one format stays; all of them is the default, left out.
            picked.length > 0 &&
            update((e) => {
              if (picked.length === formats.length) delete e.formats;
              else e.formats = formats.filter((id) => picked.includes(id));
            })
          }
          data-guide="modality-formats"
        >
          {descriptor.formats.map((format) => (
            <Checkbox key={format.id} value={format.id}>
              {formatName(intl, plugin, format)}
            </Checkbox>
          ))}
        </CheckboxGroup>
      )}
      {deid && deid.profiles.length > 0 && (
        <div className="flex flex-col gap-3" data-guide="modality-deid">
          <Select
            label={intl.formatMessage(messages.profile)}
            description={profile && deidDescription(intl, profile)}
            value={profile ? profile.id : null}
            onChange={(key) =>
              key !== null &&
              update((e) => {
                e.deid = { ...e.deid, profile: String(key) };
              })
            }
            isRequired
            className="max-w-md"
          >
            {deid.profiles.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {deidName(intl, p)}
              </SelectItem>
            ))}
          </Select>
          {deid.options.length > 0 && (
            <CheckboxGroup
              label={intl.formatMessage(messages.options)}
              description={intl.formatMessage(messages.optionsText)}
              value={entry.deid?.options ?? []}
              onChange={(picked) =>
                update((e) => {
                  const options = deid.options.map((o) => o.id).filter((id) => picked.includes(id));
                  e.deid = { profile: e.deid?.profile ?? deid.profiles[0]?.id ?? "", options };
                })
              }
            >
              {deid.options.map((option) => (
                // One line each; the standard's wording is behind the "?".
                <div key={option.id} className="flex items-center gap-1">
                  <Checkbox value={option.id}>{deidName(intl, option)}</Checkbox>
                  <HelpTip topic={deidName(intl, option)}>{deidDescription(intl, option)}</HelpTip>
                </div>
              ))}
            </CheckboxGroup>
          )}
        </div>
      )}
      {(layouts.length > 0 || protocols.length > 0) && (
        <div className="flex flex-wrap gap-3">
          {layouts.length > 0 && (
            <OptionalIdSelect
              label={intl.formatMessage(messages.layout)}
              value={entry.layout}
              choices={layouts}
              name={(id) => layoutLabel(intl, id)}
              onChange={(layout) =>
                update((e) => {
                  if (layout === undefined) delete e.layout;
                  else e.layout = layout;
                })
              }
            />
          )}
          {protocols.length > 0 && (
            <OptionalIdSelect
              label={intl.formatMessage(messages.hangingProtocol)}
              value={entry.hangingProtocol}
              choices={protocols}
              name={(id) => {
                const known = protocolNames[id];
                return known ? intl.formatMessage(known) : id;
              }}
              onChange={(protocol) =>
                update((e) => {
                  if (protocol === undefined) delete e.hangingProtocol;
                  else e.hangingProtocol = protocol;
                })
              }
            />
          )}
        </div>
      )}
    </>
  );
}

/** A select of descriptor IDs, with "Not set" for leaving the member out. */
function OptionalIdSelect({
  label,
  value,
  choices,
  name,
  onChange,
}: {
  label: string;
  value: string | undefined;
  choices: readonly string[];
  /** A choice's name for people. */
  name: (id: string) => string;
  onChange: (value: string | undefined) => void;
}) {
  const intl = useIntl();
  return (
    <Select
      label={label}
      value={value ?? NOT_SET}
      onChange={(key) => key !== null && onChange(key === NOT_SET ? undefined : String(key))}
      className="min-w-48"
    >
      <SelectItem id={NOT_SET}>{intl.formatMessage(messages.notSet)}</SelectItem>
      {choices.map((choice) => (
        <SelectItem key={choice} id={choice}>
          {name(choice)}
        </SelectItem>
      ))}
    </Select>
  );
}

function Entries({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const text = useText();
  const { draft, edit } = useDraft(wizard);
  const entries = draft.modalities;
  const selection = useSelectedItem("modalities", entries.length);
  const selectAdded = () => selection[1](entries.length);
  const entryTitle = (entry: DraftModality, plugin: ModalityPlugin | undefined) =>
    (entry.name === undefined ? "" : text(entry.name)) ||
    (plugin && modalityName(intl, plugin)) ||
    entry.id;
  const update = (index: number, change: (entry: DraftModality) => void) =>
    edit((d) => {
      const entry = d.modalities[index];
      if (entry) change(entry);
    });
  return (
    <Section
      title={intl.formatMessage(messages.enabledTitle)}
      guide="wizard-modality-entries"
      pointer="/modalities"
      deep={false}
      help={<FormattedMessage {...messages.enabledText} />}
    >
      {entries.length === 0 ? (
        <>
          <EmptyState
            size="compact"
            title={<FormattedMessage {...messages.none} />}
            description={<FormattedMessage {...messages.noneNext} />}
            data-guide="modalities-empty"
          />
          {/* The first choice is made here; later ones behind "Add modality". */}
          <div data-guide="wizard-modality-catalog">
            <CatalogBody wizard={wizard} onAdd={selectAdded} />
          </div>
        </>
      ) : (
        <ItemList
          selection={selection}
          label={intl.formatMessage(messages.enabledTitle)}
          guide={(index) => `modality-row-${index}`}
          rows={entries.map((entry, index) => {
            const plugin = registry.modality(entry.plugin);
            return {
              title: entryTitle(entry, plugin),
              summary: plugin ? modalityName(intl, plugin) : entry.plugin,
              problems: problemsAt(wizard.shown, `/modalities/${index}`).length,
            };
          })}
          detail={(index) => {
            const entry = entries[index];
            if (!entry) return null;
            const plugin = registry.modality(entry.plugin);
            const title = entryTitle(entry, plugin);
            return (
              <ItemCard
                // Keyed by position: keying by the ID would remount a card while its ID is typed.
                key={index}
                title={title}
                guide={`modality-entry-${index}`}
                index={index}
                count={entries.length}
                onMove={(to) => edit((d) => moveItem(d.modalities, index, to))}
                onRemove={() =>
                  edit((d) => {
                    const [removed] = d.modalities.splice(index, 1);
                    if (removed) dropRefs(d, "modality", removed.id);
                  })
                }
                pointer={`/modalities/${index}`}
                problems={problemsAt(wizard.shown, `/modalities/${index}`)}
              >
                <span className="flex items-center gap-1 text-xs text-fg-muted">
                  <HelpTip topic={intl.formatMessage(messages.pluginTopic)}>
                    <span className="font-mono">
                      {intl.formatMessage(pluginMessage, { plugin: entry.plugin })}
                    </span>
                  </HelpTip>
                </span>
                <div className="flex flex-wrap items-start gap-2">
                  <NameField
                    label={intl.formatMessage(messages.displayName)}
                    value={entry.name}
                    isRequired={false}
                    onChange={(name) =>
                      update(index, (e) => {
                        if (name) e.name = name;
                        else delete e.name;
                      })
                    }
                  />
                  <IdField
                    value={entry.id}
                    onChange={(id) =>
                      edit((d) => {
                        const target = d.modalities[index];
                        if (!target) return;
                        renameRefs(
                          d,
                          "modality",
                          d.modalities.map((m) => m.id),
                          target.id,
                          id,
                        );
                        target.id = id;
                      })
                    }
                  />
                </div>
                <EntryFields
                  entry={entry}
                  plugin={plugin}
                  update={(change) => update(index, change)}
                  renameSequence={(previous, next) =>
                    edit((d) => {
                      const target = d.modalities[index];
                      if (!target) return;
                      const rename = renamed(previous, next);
                      if (rename) {
                        const ids = previous.map((s) => s.id);
                        renameRefs(d, { sequenceOf: target.id }, ids, ...rename);
                      }
                      target.sequences = next;
                    })
                  }
                />
              </ItemCard>
            );
          }}
        />
      )}
      {entries.length > 0 && <AddModality wizard={wizard} onAdd={selectAdded} />}
      <ProblemList
        problems={problemsAt(wizard.shown, "/modalities").filter(
          (p) => !/^\/modalities\/[0-9]/.test(p.pointer),
        )}
      />
    </Section>
  );
}

/** The plugin catalog with its search; `onAdd` runs after an entry was added. */
function CatalogBody({ wizard, onAdd }: { wizard: WizardState; onAdd?: () => void }) {
  const intl = useIntl();
  const { edit } = useDraft(wizard);
  const [query, setQuery] = useState("");
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const plugins = registry.modalities().filter((plugin) => {
    const { descriptor } = plugin;
    const haystack = [
      descriptor.name,
      descriptor.description ?? "",
      modalityName(intl, plugin),
      modalityDescription(intl, plugin) ?? "",
      ...(descriptor.keywords ?? []),
      intl.formatMessage(categoryMessages[descriptor.category]),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  const categories = [...new Set(plugins.map((p) => p.descriptor.category))];
  return (
    <div className="flex flex-col gap-3">
      <TextField
        type="search"
        label={intl.formatMessage(messages.search)}
        value={query}
        onChange={setQuery}
        className="max-w-sm"
      />
      {categories.length === 0 && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noMatch} />
        </p>
      )}
      {categories.map((category) => (
        <section
          key={category}
          className="flex flex-col gap-2"
          aria-label={intl.formatMessage(categoryMessages[category])}
        >
          <h4 className="text-sm font-semibold text-fg-muted">
            {intl.formatMessage(categoryMessages[category])}
          </h4>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
            {plugins
              .filter((p) => p.descriptor.category === category)
              .map((plugin) => {
                const { descriptor } = plugin;
                const name = modalityName(intl, plugin);
                const description = modalityDescription(intl, plugin);
                return (
                  <li
                    key={descriptor.id}
                    className="flex flex-col gap-1.5 rounded-panel border border-line p-3"
                    data-guide={`catalog-${descriptor.id}`}
                  >
                    <span className="text-sm font-medium">{name}</span>
                    {description && <span className="text-xs text-fg-muted">{description}</span>}
                    {descriptor.formats.length > 0 && (
                      <span className="font-mono text-xs text-fg-muted">
                        {descriptor.formats.map((f) => formatName(intl, plugin, f)).join(", ")}
                      </span>
                    )}
                    <Button
                      className="mt-1 self-start"
                      isDisabled={wizard.readOnly}
                      onPress={() => {
                        edit((d) => {
                          d.modalities.push(
                            newEntry(
                              plugin,
                              d.modalities.map((m) => m.id),
                            ),
                          );
                        });
                        onAdd?.();
                      }}
                    >
                      <Plus aria-hidden />
                      {intl.formatMessage(addMessage, { name })}
                    </Button>
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The catalog behind a button, once the project has a modality. */
function AddModality({ wizard, onAdd }: { wizard: WizardState; onAdd: () => void }) {
  const intl = useIntl();
  return (
    <DialogTrigger>
      <Button
        className="self-start"
        isDisabled={wizard.readOnly}
        data-guide="wizard-modality-catalog"
      >
        <Plus aria-hidden />
        <FormattedMessage {...messages.addModality} />
      </Button>
      <Modal className="max-w-2xl">
        <Dialog
          title={intl.formatMessage(messages.addModality)}
          className="max-h-[85dvh] overflow-y-auto"
        >
          {({ close }) => (
            <div>
              <CatalogBody
                wizard={wizard}
                onAdd={() => {
                  onAdd();
                  close();
                }}
              />
            </div>
          )}
        </Dialog>
      </Modal>
    </DialogTrigger>
  );
}

export function ModalitiesStep({ wizard }: { wizard: WizardState }) {
  return (
    <div className="flex flex-col gap-4">
      <ReadOnly wizard={wizard}>
        <Entries wizard={wizard} />
      </ReadOnly>
      <WorkspacePreview draft={readDraft(wizard.text)} />
    </div>
  );
}
