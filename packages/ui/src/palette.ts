/**
 * The annotation label palette (spec §17), as manifests store colours: `#RRGGBB` in uppercase.
 * The same 12 hues are the `--ygg-label-N` tokens; a label without its own colour takes the next
 * one in this order.
 */
export const LABEL_PALETTE = [
  "#E5484D",
  "#0091FF",
  "#FFB224",
  "#8E4EC6",
  "#30A46C",
  "#F76808",
  "#E93D82",
  "#12A594",
  "#FFE629",
  "#5EB0EF",
  "#A18072",
  "#7CE2FE",
] as const;

/** The first palette colour that `used` lacks, cycling once every colour is taken. */
export function nextLabelColor(used: readonly string[]): string {
  const taken = new Set(used.map((color) => color.toUpperCase()));
  return (
    LABEL_PALETTE.find((color) => !taken.has(color)) ??
    (LABEL_PALETTE[used.length % LABEL_PALETTE.length] as string)
  );
}
