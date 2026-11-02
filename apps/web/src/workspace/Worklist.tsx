import type { AnnotationTypePlugin } from "@yggdrasil/plugin-api";
import type { Name } from "@yggdrasil/specs";
import {
  Button,
  EmptyState,
  IconButton,
  NumberField,
  Select,
  SelectItem,
  TextField,
  Tree,
  TreeItem,
} from "@yggdrasil/ui";
import { useShell } from "@yggdrasil/viewer-shell";
import { Circle, CircleCheck, CircleDot, Filter, RefreshCw } from "lucide-react";
import { type ReactNode, useId, useMemo } from "react";
import { Collection, type Key } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { Schemas } from "../api/client.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { DerivedBadge } from "./DerivedFrom.tsx";
import {
  type FormFilterControl,
  formPredicates,
  type UrlFormFilters,
  withUrlFilter,
} from "./formFilters.ts";
import {
  ancestorKeys,
  locate,
  type PatientStatus,
  patientStatus,
  type WorklistNode,
  worklistTree,
} from "./worklist.ts";

const messages = defineMessages({
  label: { id: "workspace.worklist.label", defaultMessage: "Patients, studies and series" },
  search: { id: "workspace.worklist.search", defaultMessage: "Search pseudonyms" },
  site: { id: "workspace.worklist.site", defaultMessage: "Site" },
  allSites: { id: "workspace.worklist.allSites", defaultMessage: "All sites" },
  refresh: { id: "workspace.worklist.refresh", defaultMessage: "Refresh the worklist" },
  empty: { id: "workspace.worklist.empty", defaultMessage: "No patients yet." },
  emptyNext: {
    id: "workspace.worklist.emptyNext",
    defaultMessage: "Uploaders add patients from the project's upload page.",
  },
  noMatch: { id: "workspace.worklist.noMatch", defaultMessage: "No patient matches." },
  done: { id: "workspace.worklist.done", defaultMessage: "Complete" },
  started: { id: "workspace.worklist.started", defaultMessage: "In progress" },
  todo: { id: "workspace.worklist.todo", defaultMessage: "Not started" },
  noImages: { id: "workspace.worklist.noImages", defaultMessage: "No images" },
  filtersTitle: { id: "workspace.worklist.filtersTitle", defaultMessage: "Clinical form filters" },
  any: { id: "workspace.worklist.any", defaultMessage: "Any" },
  yes: { id: "workspace.worklist.yes", defaultMessage: "Yes" },
  no: { id: "workspace.worklist.no", defaultMessage: "No" },
  clearFilters: { id: "workspace.worklist.clearFilters", defaultMessage: "Clear filters" },
});

const filtersMessage = defineMessage<{ count: number }>({
  id: "workspace.worklist.filters",
  defaultMessage: "{count, plural, =0 {Filters} other {Filters (#)}}",
});
const fromMessage = defineMessage<{ field: string }>({
  id: "workspace.worklist.from",
  defaultMessage: "{field} from",
});
const toMessage = defineMessage<{ field: string }>({
  id: "workspace.worklist.to",
  defaultMessage: "{field} to",
});
const containsMessage = defineMessage<{ field: string }>({
  id: "workspace.worklist.contains",
  defaultMessage: "{field} contains",
});

const scopeMessage = defineMessage<{ site: string }>({
  id: "workspace.worklist.scope",
  defaultMessage: "Site: {site}",
});
const countMessage = defineMessage<{ total: number }>({
  id: "workspace.worklist.count",
  defaultMessage: "{total, plural, one {# patient} other {# patients}}",
});
const matchMessage = defineMessage<{ shown: number; total: number }>({
  id: "workspace.worklist.matches",
  defaultMessage: "{shown} of {total, plural, one {# patient} other {# patients}}",
});
const imagesMessage = defineMessage<{ count: number }>({
  id: "workspace.worklist.images",
  defaultMessage: "{count, plural, one {# image} other {# images}}",
});
const unreadableMessage = defineMessage<{ count: number }>({
  id: "workspace.worklist.unreadable",
  defaultMessage:
    "{count, plural, one {# record could not be decrypted or verified and is not listed.} other {# records could not be decrypted or verified and are not listed.}}",
});

const statusIcons: Record<PatientStatus, ReactNode> = {
  done: <CircleCheck aria-hidden className="text-ok-fg" />,
  started: <CircleDot aria-hidden className="text-warn-fg" />,
  todo: <Circle aria-hidden className="text-fg-muted" />,
};

const NO_CONTROLS: readonly FormFilterControl[] = [];
const NO_TYPES: ReadonlyMap<string, AnnotationTypePlugin | undefined> = new Map();

/** What the worklist shows; kept by the page, so it survives the phone layout's sheet. */
export interface WorklistView {
  readonly text: string;
  readonly siteId: string;
  readonly expanded: ReadonlySet<Key>;
  /** "Contains" texts of clinical form fields, by field ID (never in the URL). */
  readonly formText: Readonly<Record<string, string>>;
  /** Whether the clinical form filters are shown; null until toggled (open when some are set). */
  readonly filtersOpen: boolean | null;
}

/** The clinical form filters: the controls of the manifest's fields and the URL's values. */
export interface WorklistForm {
  readonly controls: readonly FormFilterControl[];
  /** The type plugin of each field, by field ID. */
  readonly types: ReadonlyMap<string, AnnotationTypePlugin | undefined>;
  /** The choices and ranges, kept in the URL. */
  readonly filters: UrlFormFilters | undefined;
  readonly onFiltersChange: (filters: UrlFormFilters | undefined) => void;
}

export interface WorklistProps {
  index: ProjectIndex;
  sites: readonly Schemas["SiteOut"][];
  /** The member's site, when the server scopes them to one. */
  scopedSiteId: string | null;
  selected: string | undefined;
  onSelect: (id: string) => void;
  /** Null until the user changes it: then the selected item's ancestors are expanded. */
  view: WorklistView | null;
  onViewChange: (view: WorklistView) => void;
  syncing: boolean;
  onRefresh: () => void;
  /** Clinical form filters; none when the manifest has no form. */
  form?: WorklistForm;
  /** A series' thumbnail, drawn before its name; nothing when it has none. */
  thumbnail?: (seriesId: string) => ReactNode;
  /** Names the processor of a derived series (architecture §39) by registration ID. */
  processorName?: (registrationId: string) => string;
}

/** The worklist zone: search and site filter over the decrypted index, as a virtualized tree. */
export function Worklist({
  index,
  sites,
  scopedSiteId,
  selected,
  onSelect,
  view,
  onViewChange,
  syncing,
  onRefresh,
  form,
  thumbnail,
  processorName,
}: WorklistProps) {
  const intl = useIntl();
  const { dismissPanels } = useShell();
  const current = view ?? {
    text: "",
    siteId: "",
    expanded: new Set(ancestorKeys(locate(index, selected))),
    formText: {},
    filtersOpen: null,
  };
  const { text, siteId, expanded, formText } = current;
  const update = (change: Partial<WorklistView>) => onViewChange({ ...current, ...change });
  const siteNames = new Map(sites.map((site) => [site.id, site.name]));
  const filterable = scopedSiteId === null && sites.length > 1;
  const controls = form?.controls ?? NO_CONTROLS;
  const types = form?.types ?? NO_TYPES;
  const urlFilters = form?.filters;
  const predicates = useMemo(
    () => formPredicates(controls, types, urlFilters ?? {}, formText),
    [controls, types, urlFilters, formText],
  );
  const activeFilters = Object.keys(predicates).length;
  const filtersOpen = current.filtersOpen ?? activeFilters > 0;
  const nodes = useMemo(
    () => worklistTree(index, { text, siteId: siteId || undefined, form: predicates }),
    [index, text, siteId, predicates],
  );

  const renderNode = (node: WorklistNode): ReactNode => {
    if (node.kind === "patient") {
      const status = patientStatus(node.entry.completion);
      return (
        <TreeItem
          id={node.id}
          textValue={node.entry.meta.pseudonym}
          data-guide="worklist-patient"
          content={
            <span className="flex min-w-0 flex-1 items-center gap-2">
              {statusIcons[status]}
              <span className="truncate font-medium">{node.entry.meta.pseudonym}</span>
              <span className="sr-only">
                <FormattedMessage {...messages[status]} />
              </span>
              {filterable && (
                <span className="ms-auto truncate text-xs text-fg-muted">
                  {siteNames.get(node.entry.siteId)}
                </span>
              )}
            </span>
          }
        >
          <Collection items={node.children}>{renderNode}</Collection>
        </TreeItem>
      );
    }
    if (node.kind === "study") {
      const { meta } = node.entry;
      const name = meta.label ?? meta.timepoint ?? meta.date ?? String(node.entry.ordinal + 1);
      return (
        <TreeItem
          id={node.id}
          textValue={name}
          data-guide="worklist-study"
          content={
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate">{name}</span>
              {meta.date && meta.date !== name && (
                <span className="ms-auto font-mono text-xs text-fg-muted">{meta.date}</span>
              )}
            </span>
          }
        >
          <Collection items={node.children}>{renderNode}</Collection>
        </TreeItem>
      );
    }
    const { entry } = node;
    const name = entry.meta.description ?? entry.modality;
    return (
      <TreeItem
        id={node.id}
        textValue={name}
        data-guide="worklist-series"
        content={
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {thumbnail?.(node.id)}
            <span className="truncate">{name}</span>
            {processorName && (
              <DerivedBadge index={index} entry={entry} processorName={processorName} />
            )}
            <span className="ms-auto shrink-0 font-mono text-xs text-fg-muted">
              {entry.modality}
            </span>
            <span className="shrink-0 text-xs text-fg-muted">
              {entry.assetCount === 0 ? (
                <FormattedMessage {...messages.noImages} />
              ) : (
                <FormattedMessage {...imagesMessage} values={{ count: entry.assetCount }} />
              )}
            </span>
          </span>
        }
      />
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <div className="flex items-end gap-1">
        <TextField
          label={intl.formatMessage(messages.search)}
          value={text}
          onChange={(next) => update({ text: next })}
          type="search"
          className="min-w-0 flex-1"
          data-guide="worklist-search"
        />
        <IconButton
          icon={RefreshCw}
          label={intl.formatMessage(messages.refresh)}
          isDisabled={syncing}
          onPress={onRefresh}
          className={syncing ? "[&_svg]:animate-spin motion-reduce:[&_svg]:animate-none" : ""}
          data-guide="worklist-refresh"
        />
      </div>
      {filterable && (
        <Select
          label={intl.formatMessage(messages.site)}
          selectedKey={siteId}
          onSelectionChange={(key) => update({ siteId: typeof key === "string" ? key : "" })}
          data-guide="worklist-site"
        >
          <SelectItem id="">{intl.formatMessage(messages.allSites)}</SelectItem>
          {sites.map((site) => (
            <SelectItem key={site.id} id={site.id}>
              {site.name}
            </SelectItem>
          ))}
        </Select>
      )}
      {controls.length > 0 && form && (
        <FormFilters
          controls={controls}
          filters={urlFilters}
          onFiltersChange={form.onFiltersChange}
          texts={formText}
          onTextsChange={(next) => update({ formText: next })}
          open={filtersOpen}
          onOpenChange={(open) => update({ filtersOpen: open })}
          active={activeFilters}
        />
      )}
      <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span data-guide="worklist-count">
          {nodes.length === index.patients.size ? (
            <FormattedMessage {...countMessage} values={{ total: index.patients.size }} />
          ) : (
            <FormattedMessage
              {...matchMessage}
              values={{ shown: nodes.length, total: index.patients.size }}
            />
          )}
        </span>
        {scopedSiteId !== null && (
          <span data-guide="worklist-scope">
            <FormattedMessage
              {...scopeMessage}
              values={{ site: siteNames.get(scopedSiteId) ?? scopedSiteId.slice(0, 8) }}
            />
          </span>
        )}
      </div>
      {index.unreadable.size > 0 && (
        <p className="text-xs text-warn-fg" data-guide="worklist-unreadable">
          <FormattedMessage {...unreadableMessage} values={{ count: index.unreadable.size }} />
        </p>
      )}
      <Tree
        aria-label={intl.formatMessage(messages.label)}
        items={nodes}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={selected ? [selected] : []}
        onSelectionChange={(keys) => {
          if (keys === "all") return;
          const [id] = keys;
          if (typeof id !== "string") return;
          onSelect(id);
          dismissPanels();
        }}
        expandedKeys={expanded}
        onExpandedChange={(keys) => update({ expanded: keys })}
        renderEmptyState={() =>
          index.patients.size === 0 ? (
            <EmptyState
              size="compact"
              // The empty tree centres what it shows; this block is the list's place instead:
              // at its top, aligned to the start like the patients it stands for.
              className="w-full self-start p-3"
              title={intl.formatMessage(messages.empty)}
              description={intl.formatMessage(messages.emptyNext)}
              data-guide="worklist-empty"
            />
          ) : (
            intl.formatMessage(messages.noMatch)
          )
        }
        className="min-h-0 flex-1"
        data-guide="worklist-tree"
      >
        {renderNode}
      </Tree>
    </div>
  );
}

/** The display text of a manifest name: an encrypted one this member could not open shows its ID. */
function plain(name: Name, fallback: string): string {
  return typeof name === "string" && name !== "" ? name : fallback;
}

/** The clinical form filters: a toggle with the count, and a control per field. */
function FormFilters({
  controls,
  filters,
  onFiltersChange,
  texts,
  onTextsChange,
  open,
  onOpenChange,
  active,
}: {
  controls: readonly FormFilterControl[];
  filters: UrlFormFilters | undefined;
  onFiltersChange: (filters: UrlFormFilters | undefined) => void;
  texts: Readonly<Record<string, string>>;
  onTextsChange: (texts: Readonly<Record<string, string>>) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  active: number;
}) {
  const intl = useIntl();
  const panelId = useId();
  const set = (field: string, filter: Parameters<typeof withUrlFilter>[2]) =>
    onFiltersChange(withUrlFilter(filters, field, filter));
  return (
    <div className="flex flex-col gap-2" data-guide="worklist-filters">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          aria-expanded={open}
          aria-controls={panelId}
          onPress={() => onOpenChange(!open)}
          data-guide="worklist-filters-toggle"
        >
          <Filter aria-hidden />
          <FormattedMessage {...filtersMessage} values={{ count: active }} />
        </Button>
        {active > 0 && (
          <Button
            variant="ghost"
            onPress={() => {
              onFiltersChange(undefined);
              onTextsChange({});
            }}
            data-guide="worklist-filters-clear"
          >
            <FormattedMessage {...messages.clearFilters} />
          </Button>
        )}
      </div>
      <fieldset
        id={panelId}
        aria-label={intl.formatMessage(messages.filtersTitle)}
        hidden={!open}
        className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
      >
        {controls.map((control) => {
          const name = plain(control.name, control.field);
          const filter = filters?.[control.field];
          if (control.kind === "choice") {
            const chosen = filter && "choice" in filter ? filter.choice : "";
            return (
              <Select
                key={control.field}
                label={name}
                selectedKey={chosen}
                onSelectionChange={(key) =>
                  set(control.field, typeof key === "string" && key ? { choice: key } : undefined)
                }
                data-guide={`worklist-filter-${control.field}`}
              >
                <SelectItem id="">{intl.formatMessage(messages.any)}</SelectItem>
                {control.options.map((option) => (
                  <SelectItem key={option.id} id={option.id}>
                    {control.boolean
                      ? intl.formatMessage(option.id === "yes" ? messages.yes : messages.no)
                      : plain(option.name, option.id)}
                  </SelectItem>
                ))}
              </Select>
            );
          }
          if (control.kind === "range") {
            const range = filter && !("choice" in filter) ? filter : {};
            const change = (bound: "min" | "max", value: number) => {
              const next = { ...range, [bound]: Number.isFinite(value) ? value : undefined };
              if (next.min === undefined) delete next.min;
              if (next.max === undefined) delete next.max;
              set(
                control.field,
                next.min === undefined && next.max === undefined ? undefined : next,
              );
            };
            return (
              <div
                key={control.field}
                className="grid grid-cols-2 gap-2"
                data-guide={`worklist-filter-${control.field}`}
              >
                <NumberField
                  label={intl.formatMessage(fromMessage, { field: name })}
                  value={range.min ?? Number.NaN}
                  onChange={(value) => change("min", value)}
                />
                <NumberField
                  label={intl.formatMessage(toMessage, { field: name })}
                  value={range.max ?? Number.NaN}
                  onChange={(value) => change("max", value)}
                />
              </div>
            );
          }
          return (
            <TextField
              key={control.field}
              label={intl.formatMessage(containsMessage, { field: name })}
              value={texts[control.field] ?? ""}
              onChange={(next) => onTextsChange({ ...texts, [control.field]: next })}
              type="search"
              data-guide={`worklist-filter-${control.field}`}
            />
          );
        })}
      </fieldset>
    </div>
  );
}
