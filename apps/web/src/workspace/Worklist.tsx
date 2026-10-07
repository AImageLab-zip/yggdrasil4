import {
  EmptyState,
  IconButton,
  Select,
  SelectItem,
  TextField,
  Tree,
  TreeItem,
} from "@yggdrasil/ui";
import { useShell } from "@yggdrasil/viewer-shell";
import { Circle, CircleCheck, CircleDot, RefreshCw } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { Collection, type Key } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { Schemas } from "../api/client.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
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

/** What the worklist shows; kept by the page, so it survives the phone layout's sheet. */
export interface WorklistView {
  readonly text: string;
  readonly siteId: string;
  readonly expanded: ReadonlySet<Key>;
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
}: WorklistProps) {
  const intl = useIntl();
  const { dismissPanels } = useShell();
  const current = view ?? {
    text: "",
    siteId: "",
    expanded: new Set(ancestorKeys(locate(index, selected))),
  };
  const { text, siteId, expanded } = current;
  const update = (change: Partial<WorklistView>) => onViewChange({ ...current, ...change });
  const siteNames = new Map(sites.map((site) => [site.id, site.name]));
  const filterable = scopedSiteId === null && sites.length > 1;
  const nodes = useMemo(
    () => worklistTree(index, { text, siteId: siteId || undefined }),
    [index, text, siteId],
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
            <span className="truncate">{name}</span>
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
              className="p-3"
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
