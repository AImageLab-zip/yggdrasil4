/**
 * The view in the workspace's address (architecture §11): the main view's slice (`slice`, from
 * 1), a grey-scale window (`w`, `l`), the zoom relative to the fitted image (`z`) and the pan
 * from the fitted centre (`x`, `y`, world units along the screen's axes). The single viewer keeps
 * them as search keys; each cell of a hanging protocol keeps the same keys, and its volume, in
 * `cells`, by position in the protocol (`protocol`) the study shows.
 */
import type { ViewerView } from "@yggdrasil/plugin-api";

/** The view's keys as the address writes them. */
export interface AddressView {
  slice?: number;
  w?: number;
  l?: number;
  z?: number;
  x?: number;
  y?: number;
}

/**
 * A hanging protocol cell's view: the view's keys and the volume shown (from 0; kept even when
 * 0, since a cell may name another volume first).
 */
export interface CellView extends AddressView {
  volume?: number;
}

/** Every key of {@link AddressView}, which a move to another item drops. */
export const VIEW_KEYS = ["slice", "w", "l", "z", "x", "y"] as const;

/** The most cells a protocol's address keeps. */
const MAX_CELLS = 16;
/** Zooms past these are typos, not views. */
const ZOOM_RANGE = [0.01, 100] as const;
const PAN_LIMIT = 1e6;

const number = (value: unknown) =>
  value === undefined || value === "" ? Number.NaN : Number(value);

/** The view's keys of a search object (the address' or a cell's), each kept only when valid. */
export function parseView(search: Readonly<Record<string, unknown>>): AddressView {
  const slice = number(search.slice);
  const [w, l] = [number(search.w), number(search.l)];
  const z = number(search.z);
  const [x, y] = [number(search.x), number(search.y)];
  const panned =
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Math.abs(x) <= PAN_LIMIT &&
    Math.abs(y) <= PAN_LIMIT;
  return {
    ...(Number.isSafeInteger(slice) && slice >= 1 && { slice }),
    ...(Number.isFinite(w) && Number.isFinite(l) && w > 0 && { w, l }),
    ...(Number.isFinite(z) && z >= ZOOM_RANGE[0] && z <= ZOOM_RANGE[1] && { z }),
    ...(panned && { x, y }),
  };
}

/** A protocol's cell views, by cell; null for a cell the address says nothing of. */
export function parseCells(value: unknown): (CellView | null)[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CELLS) return undefined;
  const cells = value.map((cell): CellView | null => {
    if (typeof cell !== "object" || cell === null || Array.isArray(cell)) return null;
    const record = cell as Record<string, unknown>;
    const volume = number(record.volume);
    const view: CellView = {
      ...parseView(record),
      ...(Number.isSafeInteger(volume) && volume >= 0 && { volume }),
    };
    return Object.keys(view).length > 0 ? view : null;
  });
  return cells.some((cell) => cell !== null) ? cells : undefined;
}

/** What the viewer opens on, of the address' keys; undefined when they say nothing. */
export function viewerView(view: AddressView | null | undefined): ViewerView | undefined {
  if (!view) return undefined;
  const { slice, w, l, z, x, y } = view;
  const shown: ViewerView = {
    ...(slice !== undefined && { slice }),
    ...(w !== undefined && l !== undefined && { window: { width: w, center: l } }),
    ...(z !== undefined && { zoom: z }),
    ...(x !== undefined && y !== undefined && { pan: [x, y] as const }),
  };
  return Object.keys(shown).length > 0 ? shown : undefined;
}

/** The address' keys of a view the viewer reports (a fitted, centred view has no `z`, `x`, `y`). */
export function addressView(view: ViewerView): AddressView {
  return {
    ...(view.slice !== undefined && { slice: view.slice }),
    ...(view.window && { w: view.window.width, l: view.window.center }),
    ...(view.zoom !== undefined && view.zoom !== 1 && { z: view.zoom }),
    ...(view.pan && (view.pan[0] !== 0 || view.pan[1] !== 0) && { x: view.pan[0], y: view.pan[1] }),
  };
}

/** `search` without the view's keys. */
export function withoutView<T extends AddressView>(search: T): Omit<T, (typeof VIEW_KEYS)[number]> {
  const { slice: _slice, w: _w, l: _l, z: _z, x: _x, y: _y, ...rest } = search;
  return rest;
}

/** `cells` with cell `index` changed by `change` (null drops it); undefined when none is left. */
export function withCell(
  cells: readonly (CellView | null)[] | undefined,
  index: number,
  change: (cell: CellView) => CellView,
): (CellView | null)[] | undefined {
  if (index < 0 || index >= MAX_CELLS) return cells ? [...cells] : undefined;
  const next = [...(cells ?? [])];
  while (next.length <= index) next.push(null);
  const changed = change(next[index] ?? {});
  next[index] = Object.keys(changed).length > 0 ? changed : null;
  while (next.length > 0 && next[next.length - 1] === null) next.pop();
  return next.length > 0 ? next : undefined;
}
