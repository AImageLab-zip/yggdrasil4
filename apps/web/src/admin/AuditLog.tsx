import { useQuery } from "@tanstack/react-query";
import { Button, ComboBox, DateField, Select, SelectItem } from "@yggdrasil/ui";
import { X } from "lucide-react";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, unwrap } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { AuditTable } from "./AuditTable.tsx";
import { ACTION_GROUPS, type ActionGroup, actionsOf, groupName } from "./auditActions.ts";
import {
  type AuditFilter,
  instanceAuditQuery,
  NO_AUDIT_FILTER,
  nextBefore,
  projectSlugsQuery,
} from "./data.ts";
import { AUDIT_PAGE_SIZE, Pager, type PageSize, usePageSize } from "./Pager.tsx";

const messages = defineMessages({
  label: { id: "admin.auditPage.label", defaultMessage: "The instance audit chain" },
  loading: { id: "admin.auditPage.loading", defaultMessage: "Loading events…" },
  pages: { id: "admin.auditPage.pages", defaultMessage: "Pages of events" },
  filters: { id: "admin.auditPage.filters", defaultMessage: "Filter events" },
  action: { id: "admin.auditPage.action", defaultMessage: "Action" },
  allActions: { id: "admin.auditPage.allActions", defaultMessage: "All actions" },
  actor: { id: "admin.auditPage.actor", defaultMessage: "By" },
  object: { id: "admin.auditPage.object", defaultMessage: "About" },
  anyone: { id: "admin.auditPage.anyone", defaultMessage: "Email" },
  anything: { id: "admin.auditPage.anything", defaultMessage: "Email or project" },
  noMatch: { id: "admin.auditPage.noMatch", defaultMessage: "No match." },
  from: { id: "admin.auditPage.from", defaultMessage: "From" },
  to: { id: "admin.auditPage.to", defaultMessage: "To" },
  clear: { id: "admin.auditPage.clear", defaultMessage: "Clear filters" },
});

interface Found {
  readonly id: string;
  readonly text: string;
}

/** Accounts whose email holds `text`, and with `projects` projects whose slug or title does. */
async function search(text: string, projects: boolean): Promise<Found[]> {
  const [users, found] = await Promise.all([
    api.GET("/v1/admin/users", { params: { query: { email: text, limit: 8 } } }).then(unwrap),
    projects
      ? api.GET("/v1/admin/projects", { params: { query: { q: text, limit: 8 } } }).then(unwrap)
      : Promise.resolve({ items: [] as { id: string; slug: string }[] }),
  ]);
  return [
    ...users.map((user) => ({ id: user.id, text: user.email })),
    ...found.items.map((project) => ({ id: project.id, text: project.slug })),
  ];
}

/** An account (or, with `projects`, a project) picked by typing part of its name. */
function Pick({
  label,
  placeholder,
  projects,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  projects: boolean;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const intl = useIntl();
  const [text, setText] = useState("");
  const q = text.trim();
  const found = useQuery({
    queryKey: ["admin", "audit", "pick", projects, q],
    queryFn: () => search(q, projects),
    enabled: q.length >= 2,
    staleTime: 30_000,
  });
  const items = q.length >= 2 ? (found.data ?? []) : [];
  return (
    <ComboBox
      className="w-56"
      label={label}
      placeholder={placeholder}
      menuTrigger="input"
      emptyText={intl.formatMessage(messages.noMatch)}
      items={items}
      inputValue={text}
      onInputChange={(next) => {
        setText(next);
        if (!next.trim() && value !== null) onChange(null);
      }}
      selectedKey={value}
      onSelectionChange={(key) => {
        const item = items.find((entry) => entry.id === key);
        if (!item) return;
        setText(item.text);
        onChange(item.id);
      }}
    >
      {(item: Found) => (
        <SelectItem id={item.id} textValue={item.text}>
          {item.text}
        </SelectItem>
      )}
    </ComboBox>
  );
}

/** The start of local day `day` (`2026-11-21`) as an ISO instant, `days` later. */
function dayStart(day: string, days = 0): string {
  const date = new Date(`${day}T00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

/** The filter bar: action group, actor, object and days; the server narrows the chain. */
function Filters({ onChange }: { onChange: (filter: AuditFilter) => void }) {
  const intl = useIntl();
  const [group, setGroup] = useState<ActionGroup | "all">("all");
  const [actor, setActor] = useState<string | null>(null);
  const [object, setObject] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // Clearing remounts the pickers, which keep their own text.
  const [generation, setGeneration] = useState(0);
  const apply = (next: {
    group?: ActionGroup | "all";
    actor?: string | null;
    object?: string | null;
    from?: string;
    to?: string;
  }) => {
    const state = { group, actor, object, from, to, ...next };
    setGroup(state.group);
    setActor(state.actor);
    setObject(state.object);
    setFrom(state.from);
    setTo(state.to);
    onChange({
      actions: state.group === "all" ? [] : actionsOf(state.group),
      actor: state.actor,
      object: state.object,
      since: state.from ? dayStart(state.from) : null,
      until: state.to ? dayStart(state.to, 1) : null,
    });
  };
  const active = group !== "all" || actor !== null || object !== null || from !== "" || to !== "";
  return (
    <fieldset
      className="flex flex-wrap items-end gap-2 px-3"
      aria-label={intl.formatMessage(messages.filters)}
      data-guide="console-audit-filters"
    >
      <Select
        className="w-52"
        label={intl.formatMessage(messages.action)}
        selectedKey={group}
        onSelectionChange={(key) => apply({ group: key as ActionGroup | "all" })}
      >
        <SelectItem id="all">{intl.formatMessage(messages.allActions)}</SelectItem>
        {ACTION_GROUPS.map((id) => (
          <SelectItem key={id} id={id}>
            {groupName(intl, id)}
          </SelectItem>
        ))}
      </Select>
      <Pick
        key={`actor-${generation}`}
        label={intl.formatMessage(messages.actor)}
        placeholder={intl.formatMessage(messages.anyone)}
        projects={false}
        value={actor}
        onChange={(id) => apply({ actor: id })}
      />
      <Pick
        key={`object-${generation}`}
        label={intl.formatMessage(messages.object)}
        placeholder={intl.formatMessage(messages.anything)}
        projects
        value={object}
        onChange={(id) => apply({ object: id })}
      />
      <DateField
        label={intl.formatMessage(messages.from)}
        value={from}
        onChange={(value) => apply({ from: value })}
      />
      <DateField
        label={intl.formatMessage(messages.to)}
        value={to}
        onChange={(value) => apply({ to: value })}
      />
      {active && (
        <Button
          variant="ghost"
          onPress={() => {
            setGeneration(generation + 1);
            apply({ group: "all", actor: null, object: null, from: "", to: "" });
          }}
        >
          <X aria-hidden />
          <FormattedMessage {...messages.clear} />
        </Button>
      )}
    </fieldset>
  );
}

/**
 * The instance audit chain, a page at a time (spec §13), for the Status page's Details. The
 * chain pages by cursor: each page starts before the last event of the one above it, so Previous
 * goes back through the cursors already seen.
 */
export function InstanceAudit() {
  const intl = useIntl();
  const [size, setSize] = usePageSize("audit", AUDIT_PAGE_SIZE);
  // The `before` cursor of every page from the newest to the one shown.
  const [cursors, setCursors] = useState<readonly (number | undefined)[]>([undefined]);
  const [filter, setFilter] = useState<AuditFilter>(NO_AUDIT_FILTER);
  const page = cursors.length - 1;
  const chain = useQuery(instanceAuditQuery(size, cursors[page], filter));
  const events = chain.data ?? [];
  const next = chain.isPlaceholderData ? undefined : nextBefore(events, size);
  // Objects of instance events are mostly projects: name them by slug while they exist, with
  // one lookup per page of events (not the whole projects table).
  const slugs = useQuery(
    projectSlugsQuery(events.flatMap((event) => (event.objectId ? [event.objectId] : []))),
  );
  const names = slugs.data ?? new Map<string, string>();
  const choose = (value: PageSize) => {
    setSize(value);
    setCursors([undefined]);
  };
  const narrow = (next: AuditFilter) => {
    setFilter(next);
    setCursors([undefined]);
  };
  const go = (to: number) => {
    if (to < page) setCursors(cursors.slice(0, to + 1));
    else if (next !== undefined) setCursors([...cursors, next]);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <Filters onChange={narrow} />
      <div className="min-h-0 flex-1 overflow-auto px-3">
        {chain.isPending ? (
          <p role="status" className="py-3 text-sm text-fg-muted">
            <FormattedMessage {...messages.loading} />
          </p>
        ) : chain.isError ? (
          <p role="alert" className="py-3 text-sm text-error-fg">
            {errorMessage(intl, chain.error)}
          </p>
        ) : (
          <AuditTable
            label={intl.formatMessage(messages.label)}
            events={events}
            names={names}
            guide="console-instance-audit"
          />
        )}
      </div>
      <div className="shrink-0 border-t border-line px-3 py-2">
        <Pager
          label={intl.formatMessage(messages.pages)}
          page={page}
          hasNext={next !== undefined}
          onPage={go}
          size={size}
          onSize={choose}
          guide="console-audit-pages"
        />
      </div>
    </div>
  );
}
