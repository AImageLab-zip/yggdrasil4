/**
 * Hanging protocols (spec §5): a grid of viewers, the rules that put a study's series in its
 * cells, the active cell (its viewer owns the toolbar and the shortcuts) and linked navigation, a
 * patient position the cells share. Positions are LPS millimetres, so the shell needs no rendering
 * library; each viewer follows them its own way.
 */
import type { HangingProtocol, ModalityPlugin } from "@yggdrasil/plugin-api";
import { ToggleButton } from "@yggdrasil/ui";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { Button, ToggleButtonGroup } from "react-aria-components";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { ToolbarGroup } from "./slots.tsx";

const messages = defineMessages({
  protocols: { id: "viewerShell.hangingProtocols", defaultMessage: "Hanging protocol" },
});
const emptyCell = defineMessage<{ sequence: string }>({
  id: "viewerShell.emptyCell",
  defaultMessage: "No {sequence} series in this study.",
});
const noSeries = defineMessage({
  id: "viewerShell.noSeriesInCell",
  defaultMessage: "No series for this cell.",
});
const activate = defineMessage<{ label: string }>({
  id: "viewerShell.activateCell",
  defaultMessage: "{label}: use the tools here",
});

/** A patient position, in LPS millimetres. */
export type WorldPoint = readonly [number, number, number];

/**
 * What a linked viewer follows: the patient point the user moved to, or null when the viewer
 * that moved has no patient geometry (a stack of pictures or of radiographs), and the place in
 * that viewer's slices or images as a fraction (0 first, 1 last), for viewers that have no
 * geometry either and follow by index.
 */
export type LinkFollower = (point: WorldPoint | null, fraction?: number) => void;

/** The cells of a linked protocol share where the user navigates to. */
export class NavigationLink {
  private readonly members = new Set<LinkFollower>();

  /**
   * Joins the link: `follow` runs whenever another member navigates. Returns `navigate`, to call
   * when the user moves this member, and `leave`.
   */
  join(follow: LinkFollower) {
    this.members.add(follow);
    return {
      navigate: (point: WorldPoint | null, fraction?: number) => {
        for (const member of [...this.members]) if (member !== follow) member(point, fraction);
      },
      leave: () => {
        this.members.delete(follow);
      },
    };
  }
}

/** Where a viewer sits in the viewer area. */
export interface ViewerCell {
  /** Whether the viewer owns the toolbar and the shortcuts (the only viewer, or the active cell). */
  readonly active: boolean;
  /** Whether other viewers share the area: layouts are then the protocol's. */
  readonly shared: boolean;
  /** The navigation the viewer shares with the other cells, if the protocol links them. */
  readonly link: NavigationLink | null;
}

const ALONE: ViewerCell = { active: true, shared: false, link: null };
const CellContext = createContext<ViewerCell>(ALONE);

/** The calling viewer's cell; a viewer outside a hanging protocol is alone and active. */
export function useViewerCell(): ViewerCell {
  return useContext(CellContext);
}

/** A series a protocol may hang. */
export interface HangingSeries {
  readonly id: string;
  /** Its manifest sequence ID. */
  readonly sequence?: string;
  /** Shown on its cell: the sequence's name or the series description. */
  readonly label: string;
}

/** A manifest sequence: its ID and name. */
export interface SequenceName {
  readonly id: string;
  readonly name: string;
}

const simple = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * The series of each cell of `protocol` (undefined for an empty cell). First, each cell with a
 * sequence rule takes the first series whose manifest sequence matches it (ID or name, ignoring
 * case and punctuation); then empty cells take the remaining series in manifest sequence order.
 */
export function assignSeries(
  protocol: HangingProtocol,
  series: readonly HangingSeries[],
  sequences: readonly SequenceName[],
): (HangingSeries | undefined)[] {
  const rank = (item: HangingSeries) => {
    const index = sequences.findIndex(({ id }) => id === item.sequence);
    return index === -1 ? sequences.length : index;
  };
  const remaining = series
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .map(({ item }) => item);
  const take = (item: HangingSeries | undefined) => {
    if (item) remaining.splice(remaining.indexOf(item), 1);
    return item;
  };
  const cells = protocol.cells.map(({ sequence: rule }) => {
    if (rule === undefined) return undefined;
    return take(
      remaining.find((item) => {
        const sequence = sequences.find(({ id }) => id === item.sequence);
        return sequence && [sequence.id, sequence.name].some((s) => simple(s) === simple(rule));
      }),
    );
  });
  return cells.map((cell) => cell ?? take(remaining[0]));
}

/** The hanging protocols `plugin` defines, in descriptor order. */
export function hangingProtocols(plugin: ModalityPlugin): string[] {
  return (plugin.descriptor.hangingProtocols ?? []).filter((id) => plugin.hangingProtocols?.[id]);
}

export interface HangingViewProps {
  plugin: ModalityPlugin;
  /** The manifest entry's protocol, used when the plugin defines it; else the plugin's first. */
  protocol?: string;
  /** The study's series of the entry. */
  series: readonly HangingSeries[];
  /** The entry's sequences, in manifest order. */
  sequences: readonly SequenceName[];
  /**
   * A series' viewer, with the cell's layout (undefined: the entry's default) and the volume it
   * names (a series of several volumes; undefined: the first).
   */
  renderSeries: (
    series: HangingSeries,
    layout: string | undefined,
    volume: number | undefined,
  ) => ReactNode;
  /** Shown when the plugin has no hanging protocol. */
  fallback: ReactNode;
}

/**
 * A study laid out by a hanging protocol. With more than one protocol available, a toolbar group
 * switches between them. Pressing a cell (or its label) makes it active.
 */
export function HangingView({
  plugin,
  protocol: preferred,
  series,
  sequences,
  renderSeries,
  fallback,
}: HangingViewProps) {
  const intl = useIntl();
  const ids = hangingProtocols(plugin);
  const [chosen, setChosen] = useState<string>();
  const [active, setActive] = useState(0);
  const id = [chosen, preferred, ids[0]].find(
    (candidate) => candidate !== undefined && ids.includes(candidate),
  );
  const protocol = id === undefined ? undefined : plugin.hangingProtocols?.[id];
  // A new link for each protocol (and study: the host keys this view by study).
  const link = useMemo(() => (protocol?.linked ? new NavigationLink() : null), [protocol]);
  const assigned = useMemo(
    () => (protocol ? assignSeries(protocol, series, sequences) : []),
    [protocol, series, sequences],
  );
  if (!protocol || id === undefined) return fallback;
  const shared = protocol.cells.length > 1;
  const activeCell = Math.min(active, protocol.cells.length - 1);

  return (
    <>
      {ids.length > 1 && (
        <ToolbarGroup label={intl.formatMessage(messages.protocols)} data-guide="hanging-protocols">
          <ToggleButtonGroup
            aria-label={intl.formatMessage(messages.protocols)}
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[id]}
            onSelectionChange={(keys) => {
              const [next] = keys;
              if (typeof next === "string") {
                setChosen(next);
                setActive(0);
              }
            }}
            className="flex"
          >
            {ids.map((option) => (
              <ToggleButton key={option} id={option} className="font-mono text-xs">
                {option}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </ToolbarGroup>
      )}
      <div
        className="absolute inset-0 grid gap-px bg-bark-900"
        style={{
          gridTemplateColumns: `repeat(${protocol.columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${protocol.rows}, minmax(0, 1fr))`,
        }}
        data-guide="hanging-protocol"
        data-protocol={id}
      >
        {protocol.cells.map((cell, index) => {
          const item = assigned[index];
          const isActive = !shared || index === activeCell;
          const label = item?.label ?? cell.sequence;
          return (
            <section
              // Each cell keeps its viewer while another becomes active.
              key={`${id}:${index}`}
              aria-label={label}
              className="relative min-h-0 min-w-0 overflow-hidden bg-bark-950"
              data-guide="hanging-cell"
              data-active={isActive}
              data-series={item?.id}
              onPointerDownCapture={() => setActive(index)}
            >
              <CellContext.Provider value={{ active: isActive, shared, link }}>
                {item ? (
                  renderSeries(item, cell.layout, cell.volume)
                ) : (
                  <EmptyCell sequence={cell.sequence} />
                )}
              </CellContext.Provider>
              {shared && isActive && (
                // Above the viewer's canvas, which would hide a border of the cell itself.
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 z-10 ring-2 ring-ash-400 ring-inset"
                />
              )}
              {shared && label !== undefined && (
                <Button
                  aria-label={intl.formatMessage(activate, { label })}
                  aria-pressed={isActive}
                  onPress={() => setActive(index)}
                  className="absolute top-1 start-1 z-10 rounded-control px-1.5 py-0.5 font-mono text-xs text-white/85 outline-none [text-shadow:0_0_2px_black] hover:bg-white/10 focus-visible:focus-ring"
                  data-guide="hanging-cell-label"
                >
                  {label}
                </Button>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

function EmptyCell({ sequence }: { sequence: string | undefined }) {
  const intl = useIntl();
  return (
    <div className="flex h-full items-center justify-center p-4 text-center">
      <p className="text-sm text-fg-muted">
        {sequence === undefined
          ? intl.formatMessage(noSeries)
          : intl.formatMessage(emptyCell, { sequence })}
      </p>
    </div>
  );
}
