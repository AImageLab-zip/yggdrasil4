/**
 * Fixing how the ingest grouped the files, before upload (WP-70): merge two series of one study,
 * or split a series by an attribute its assets differ in, or into one series per file. Merged and
 * split series are `regrouped`: a rescan (more files added) finds the same assets again and
 * `regroup` puts them back the way the uploader left them.
 */
import type { ScannedSeries } from "@yggdrasil/plugin-api";
import type { PlanPatient, PlanSeries, PlanStudy } from "./plan.ts";

/** How a series can be split: into one series per file, or by an attribute's values. */
export type SplitBy =
  | { readonly kind: "file" }
  | { readonly kind: "attribute"; readonly name: string };

/** A scanned series' assets `picked` (indexes), in that order, as a series of its own. */
function partOf(
  scanned: ScannedSeries,
  picked: readonly number[],
  key: string,
  label: string,
): ScannedSeries {
  const { attributes, ...rest } = scanned;
  const assets = picked.flatMap((i) => {
    const asset = scanned.assets[i];
    return asset ? [asset] : [];
  });
  const kept = attributes
    ? Object.fromEntries(
        Object.entries(attributes).map(([name, values]) => [
          name,
          picked.map((i) => values[i] ?? ""),
        ]),
      )
    : undefined;
  return {
    ...rest,
    key,
    label,
    assets,
    // Sizes are known per series only; they serve progress estimates.
    bytes:
      scanned.assets.length > 0
        ? Math.round((scanned.bytes * assets.length) / scanned.assets.length)
        : 0,
    ...(kept ? { attributes: kept } : {}),
  };
}

/**
 * Whether two series of one patient can become one: same plugin, format and a shared entry, in
 * one study or (WP-106) across the patient's studies, when a scanner split an acquisition over
 * two. Series of different patients never merge: giving both the same pseudonym files them as one
 * patient instead.
 */
export function canMerge(a: PlanSeries, b: PlanSeries): boolean {
  return (
    a.key !== b.key &&
    a.plugin === b.plugin &&
    a.scanned.format === b.scanned.format &&
    a.scanned.patient === b.scanned.patient &&
    a.scanned.entries.some((entry) => b.scanned.entries.includes(entry))
  );
}

/**
 * `a` and `b` as one series: `a`'s assets then `b`'s, the entries both fit, `a`'s assignment when
 * it fits both, and the risk flags of either (to be confirmed again).
 */
export function mergeSeries(a: PlanSeries, b: PlanSeries): PlanSeries {
  if (!canMerge(a, b)) throw new Error(`${a.key} and ${b.key} cannot be merged`);
  const entries = a.scanned.entries.filter((entry) => b.scanned.entries.includes(entry));
  const keep = entries.includes(a.modality) ? a : entries.includes(b.modality) ? b : undefined;
  const modality = keep?.modality ?? entries[0] ?? a.modality;
  const sequence = keep?.sequence;
  const names = new Set([
    ...Object.keys(a.scanned.attributes ?? {}),
    ...Object.keys(b.scanned.attributes ?? {}),
  ]);
  const valuesOf = (series: PlanSeries, name: string) =>
    series.scanned.assets.map((_, i) => series.scanned.attributes?.[name]?.[i] ?? "");
  const scanned: ScannedSeries = {
    ...a.scanned,
    key: `${a.scanned.key}+${b.scanned.key}`,
    modality,
    entries,
    assets: [...a.scanned.assets, ...b.scanned.assets],
    bytes: a.scanned.bytes + b.scanned.bytes,
    riskFlags: [...new Set([...a.scanned.riskFlags, ...b.scanned.riskFlags])].sort(),
    ...(names.size > 0
      ? {
          attributes: Object.fromEntries(
            [...names].map((name) => [name, [...valuesOf(a, name), ...valuesOf(b, name)]]),
          ),
        }
      : {}),
  };
  const { sequence: _, ...rest } = scanned;
  return {
    key: `${a.key}+${b.key}`,
    plugin: a.plugin,
    scanned: sequence ? { ...rest, sequence } : rest,
    modality,
    ...(sequence ? { sequence } : {}),
    excluded: false,
    confirmed: false,
    regrouped: true,
  };
}

/** The ways a series can be split: by file when it has several, and by differing attributes. */
export function splitChoices(series: PlanSeries): SplitBy[] {
  const { assets, attributes } = series.scanned;
  if (assets.length < 2) return [];
  return [
    { kind: "file" },
    ...Object.entries(attributes ?? {})
      .filter(([, values]) => new Set(values).size > 1)
      .map(([name]) => ({ kind: "attribute" as const, name })),
  ];
}

/** The series split into parts, in the order their first assets came. */
export function splitSeries(series: PlanSeries, by: SplitBy): PlanSeries[] {
  const { scanned } = series;
  const groups = new Map<string, number[]>();
  scanned.assets.forEach((_, i) => {
    const value = by.kind === "file" ? String(i + 1) : (scanned.attributes?.[by.name]?.[i] ?? "");
    groups.set(value, [...(groups.get(value) ?? []), i]);
  });
  if (groups.size < 2) return [series];
  return [...groups].map(([value, picked]) => {
    const suffix = by.kind === "file" ? `#${value}` : `${by.name}=${value}`;
    const label =
      by.kind === "file" ? `${scanned.label} · ${value}` : `${scanned.label} · ${by.name} ${value}`;
    return {
      ...series,
      key: `${series.key}/${suffix}`,
      scanned: partOf(scanned, picked, `${scanned.key}/${suffix}`, label.trim()),
      excluded: false,
      confirmed: false,
      regrouped: true,
    };
  });
}

/**
 * The patient with series `into` and `from` merged, where `into` was (in its study, WP-106): a
 * study left without series goes.
 */
export function mergeInPatient(patient: PlanPatient, into: string, from: string): PlanPatient {
  const all = patient.studies.flatMap((study) => study.series);
  const a = all.find(({ key }) => key === into);
  const b = all.find(({ key }) => key === from);
  if (!a || !b) return patient;
  const merged = mergeSeries(a, b);
  return {
    ...patient,
    studies: patient.studies.flatMap((study) => {
      const series = study.series.flatMap((item) =>
        item.key === into ? [merged] : item.key === from ? [] : [item],
      );
      return series.length > 0 ? [{ ...study, series }] : [];
    }),
  };
}

/** The study with series `key` split into its parts, where it was. */
export function splitInStudy(study: PlanStudy, key: string, by: SplitBy): PlanStudy {
  return {
    ...study,
    series: study.series.flatMap((item) => (item.key === key ? splitSeries(item, by) : [item])),
  };
}

/**
 * Freshly scanned series with the uploader's merges and splits applied again: each regrouped
 * series of `previous` whose assets are all found again (and not taken by another) takes them out
 * of the series that hold them now and comes back as it was, after the first of those series.
 */
export function regroup(
  series: readonly PlanSeries[],
  previous: readonly PlanPatient[],
): PlanSeries[] {
  const claims = previous.flatMap((patient) =>
    patient.studies.flatMap((study) => study.series.filter((item) => item.regrouped)),
  );
  if (claims.length === 0) return [...series];
  const id = (plugin: string, files: readonly number[]) => `${plugin}\n${files.join(",")}`;
  const where = new Map<string, { series: number; asset: number }>();
  series.forEach((item, s) => {
    item.scanned.assets.forEach((files, a) => {
      where.set(id(item.plugin, files), { series: s, asset: a });
    });
  });
  const taken = new Map<number, Set<number>>();
  const placed = new Map<number, PlanSeries[]>();
  for (const claim of claims) {
    const spots = claim.scanned.assets.map((files) => where.get(id(claim.plugin, files)));
    const found = spots.filter((spot) => spot !== undefined);
    if (found.length !== spots.length || found.length === 0) continue;
    if (found.some((spot) => taken.get(spot.series)?.has(spot.asset))) continue;
    for (const spot of found) {
      taken.set(spot.series, (taken.get(spot.series) ?? new Set()).add(spot.asset));
    }
    const first = found[0]?.series ?? 0;
    placed.set(first, [...(placed.get(first) ?? []), claim]);
  }
  return series.flatMap((item, s) => {
    const gone = taken.get(s);
    const left = item.scanned.assets.map((_, i) => i).filter((i) => !gone?.has(i));
    const kept =
      left.length === item.scanned.assets.length
        ? [item]
        : left.length > 0
          ? [{ ...item, scanned: partOf(item.scanned, left, item.scanned.key, item.scanned.label) }]
          : [];
    return [...kept, ...(placed.get(s) ?? [])];
  });
}
