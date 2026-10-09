// Regenerates src/generated/rules.ts from a pinned edition of the DICOM standard: the actions of
// PS3.15 Table E.1-1 (Application Level Confidentiality Profile Attributes), with keywords and VRs
// from the PS3.6 registries, the reviewed supplementary rules below, and the safe private
// attributes of PS3.15 Table E.3.10-1 (for Retain Safe Private). The DocBook sources are
// downloaded once into .cache/ and checked against their SHA-256. Deterministic; CI fails if the
// committed output differs. Run with `make gen`.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const EDITION = "2026c";
const BASE = `https://dicom.nema.org/medical/dicom/${EDITION}/source/docbook`;
const SOURCES = {
  part15: {
    url: `${BASE}/part15/part15.xml`,
    sha256: "77d60b856faf4223ab40a398c53130fc0ee9490d0d811ee3536e6d25c02ac717",
  },
  part06: {
    url: `${BASE}/part06/part06.xml`,
    sha256: "ff1dcdfb557d57db96420614fcaf6d739bb76aa74b73eba77f367be9fab0be3e",
  },
} as const;

const root = path.resolve(import.meta.dirname, "..");
const cacheDir = path.join(root, ".cache");
const outFile = path.join(root, "src/generated/rules.ts");

/** Table E.1-1's option columns, in table order, with the IDs this package gives them. */
const OPTION_COLUMNS = [
  ["Rtn. Safe Priv. Opt.", "retain-safe-private"],
  ["Rtn. UIDs Opt.", "retain-uids"],
  ["Rtn. Dev. Id. Opt.", "retain-device-id"],
  ["Rtn. Inst. Id. Opt.", "retain-institution-id"],
  ["Rtn. Pat. Chars. Opt.", "retain-patient-chars"],
  ["Rtn. Long. Full Dates Opt.", "retain-long-full-dates"],
  ["Rtn. Long. Modif. Dates Opt.", "retain-long-modified-dates"],
  ["Clean Desc. Opt.", "clean-descriptors"],
  ["Clean Struct. Cont. Opt.", "clean-structured-content"],
  ["Clean Graph. Opt.", "clean-graphics"],
] as const;
const HEADER = [
  "Attribute Name",
  "Tag",
  // The PS3.6 and PS3.3 references are links without text.
  "Retd. (from )",
  "In Std. Comp. IOD (from )",
  "Basic Prof.",
  ...OPTION_COLUMNS.map(([title]) => title),
];
const ACTION_CODES = ["D", "Z", "X", "K", "C", "U", "Z/D", "X/Z", "X/D", "X/Z/D", "X/Z/U*"];

/** Rows of Table E.1-1 whose tag is not a single PS3.6 registry entry. */
const EXTRA_ELEMENTS: Record<string, { keyword: string; vr: string }> = {
  // PS3.7 command elements.
  "00001000": { keyword: "AffectedSOPInstanceUID", vr: "UI" },
  "00001001": { keyword: "RequestedSOPInstanceUID", vr: "UI" },
  // Retired repeating groups; their elements have various VRs.
  "50xxxxxx": { keyword: "CurveData", vr: "" },
  private: { keyword: "", vr: "" },
};

/**
 * Reviewed supplementary rules (WP-41, internal review M5): attributes Table E.1-1 does not list
 * whose values identify a person, with the reason. Every other person name (PN) of the PS3.6
 * registries that the table does not list, retired ones included, is added too. Keywords and VRs
 * come from the registries, so a wrong tag fails generation.
 */
const SUPPLEMENT: readonly (readonly [
  tag: string,
  basic: string,
  reason: string,
  options?: Record<string, string>,
])[] = [
  ["00100033", "X", "a date of birth, in another calendar (LO)"],
  ["00100034", "X", "a date of death, in another calendar (LO)"],
  ["00321031", "X", "the requesting physician's name, IDs and institution"],
  // Overlay text, which Clean Graphics cleans like the table's Overlay Comments (WP-72).
  ["60xx0022", "X", "an overlay's description: free text", { "clean-graphics": "C" }],
  ["60xx1500", "X", "an overlay's label: free text", { "clean-graphics": "C" }],
];

/**
 * VRs of Table E.3.10-1 that Retain Safe Private leaves out, with the reason (WP-72): a value that
 * cannot be checked is not kept, whatever the table says of it.
 */
const SAFE_PRIVATE_EXCLUDED_VRS: Record<string, string> = {
  OB: "opaque bytes: vendor files and state that cannot be checked for text",
  OW: "opaque words: vendor pixel or file data that cannot be checked for text",
  "OW/OB": "opaque bytes: vendor pixel data that cannot be checked for text",
  "": "the table gives no VR, so the value's type cannot be checked",
};
const SAFE_PRIVATE_HEADER = ["Data Element", "Private Creator", "VR", "VM", "Meaning"];
const PERSON_NAME_REASON = "a person's name";

async function source(name: keyof typeof SOURCES): Promise<string> {
  const { url, sha256 } = SOURCES[name];
  const file = path.join(cacheDir, `${name}-${EDITION}.xml`);
  let bytes: Uint8Array | undefined;
  try {
    bytes = await readFile(file);
  } catch {
    console.log(`Downloading ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== sha256) throw new Error(`${url}: SHA-256 ${digest}, expected ${sha256}`);
  await mkdir(cacheDir, { recursive: true });
  await writeFile(file, bytes);
  return new TextDecoder().decode(bytes);
}

/** The XML of the table with this `xml:id` (DocBook tables here never nest). */
function table(xml: string, id: string): string {
  const start = xml.indexOf(`xml:id="${id}"`);
  if (start < 0) throw new Error(`Table ${id} not found`);
  return xml.slice(start, xml.indexOf("</table>", start));
}

function text(xml: string): string {
  return xml
    .replace(/<[^>]*>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(
      /&(lt|gt|quot|apos);/g,
      (_, name: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'" })[name] ?? "",
    )
    .replace(/&amp;/g, "&")
    .replace(/​/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The cell texts of each row in a `thead` or `tbody`. */
function rows(tableXml: string, part: "thead" | "tbody"): string[][] {
  const section = new RegExp(`<${part}>([\\s\\S]*?)</${part}>`).exec(tableXml)?.[1];
  if (section === undefined) throw new Error(`No ${part}`);
  return [...section.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map(([, row]) =>
    [...(row ?? "").matchAll(/<t([dh])\b[^>]*?(?:\/>|>([\s\S]*?)<\/t\1>)/g)].map(([, , cell]) =>
      text(cell ?? ""),
    ),
  );
}

/** `(0008,0050)` → `00080050`; repeating-group digits stay `x`; private attributes → `private`. */
function tagKey(cell: string): string {
  if (cell === "(gggg,eeee) where gggg is odd") return "private";
  const match = /^\(([0-9A-Fa-fx]{4}),([0-9A-Fa-fx]{4})\)$/.exec(cell);
  if (!match) throw new Error(`Unexpected tag ${cell}`);
  return `${match[1]}${match[2]}`.toUpperCase().replace(/X/g, "x");
}

function registry(part06: string): Map<string, { keyword: string; vr: string }> {
  const elements = new Map<string, { keyword: string; vr: string }>();
  for (const id of ["table_6-1", "table_7-1", "table_8-1"]) {
    for (const [tag, , keyword, vr] of rows(table(part06, id), "tbody")) {
      if (tag && keyword && vr) elements.set(tagKey(tag), { keyword, vr });
    }
  }
  return elements;
}

const [part15, part06] = [await source("part15"), await source("part06")];
const elements = registry(part06);
const e11 = table(part15, "table_E.1-1");
const header = rows(e11, "thead")[0];
if (JSON.stringify(header) !== JSON.stringify(HEADER)) {
  throw new Error(`Table E.1-1 has columns ${JSON.stringify(header)}`);
}

const rules = rows(e11, "tbody").map((cells) => {
  if (cells.length !== HEADER.length) throw new Error(`Row ${cells[0]} has ${cells.length} cells`);
  const [name = "", tagCell = "", , , basic = "", ...optionCells] = cells;
  const tag = tagKey(tagCell);
  const element = EXTRA_ELEMENTS[tag] ?? elements.get(tag);
  if (!element) throw new Error(`${name} ${tagCell} is not in the PS3.6 registries`);
  const options: Record<string, string> = {};
  for (const [i, code] of [basic, ...optionCells].entries()) {
    if (i === 0 ? !ACTION_CODES.includes(code) : code !== "" && !ACTION_CODES.includes(code)) {
      throw new Error(`${name} ${tagCell}: unknown action ${JSON.stringify(code)}`);
    }
    const option = OPTION_COLUMNS[i - 1]?.[1];
    if (option && code) options[option] = code;
  }
  return { tag, keyword: element.keyword, vr: element.vr, basic, options };
});
const tags = new Set(rules.map((rule) => rule.tag));
if (tags.size !== rules.length) throw new Error("Table E.1-1 repeats a tag");

const optionIds: readonly string[] = OPTION_COLUMNS.map(([, id]) => id);
const supplement = new Map<
  string,
  { basic: string; reason: string; options: Record<string, string> }
>();
for (const [tag, basic, reason, options = {}] of SUPPLEMENT) {
  if (tags.has(tag)) throw new Error(`Supplementary ${tag} is in Table E.1-1`);
  if (!elements.has(tag)) throw new Error(`Supplementary ${tag} is not in the PS3.6 registries`);
  for (const [option, code] of Object.entries(options)) {
    if (!optionIds.includes(option) || !ACTION_CODES.includes(code)) {
      throw new Error(`Supplementary ${tag}: unknown option action ${option} ${code}`);
    }
  }
  supplement.set(tag, { basic, reason, options });
}
for (const [tag, { vr }] of elements) {
  if (vr === "PN" && !tags.has(tag) && !supplement.has(tag)) {
    supplement.set(tag, { basic: "X", reason: PERSON_NAME_REASON, options: {} });
  }
}
const supplementary = [...supplement]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([tag, { basic, reason, options }]) => {
    const { keyword, vr } = elements.get(tag) ?? { keyword: "", vr: "" };
    return { tag, keyword, vr, basic, options, reason };
  });

// Table E.3.10-1: private attributes "thought to be safe", by group, creator and element byte.
const e310 = table(part15, "table_E.3.10-1");
if (JSON.stringify(rows(e310, "thead")[0]) !== JSON.stringify(SAFE_PRIVATE_HEADER)) {
  throw new Error(`Table E.3.10-1 has columns ${JSON.stringify(rows(e310, "thead")[0])}`);
}
const safeKeys = new Set<string>();
let excluded = 0;
const safePrivate = rows(e310, "tbody").flatMap((cells) => {
  const [tagCell = "", creator = "", vr = "", , meaning = ""] = cells;
  if (cells.length !== SAFE_PRIVATE_HEADER.length) throw new Error(`Row ${tagCell} of E.3.10-1`);
  const match = /^\(([0-9A-Fa-f]{4}),xx([0-9A-Fa-f]{2})\)$/.exec(tagCell);
  if (!match?.[1] || !match[2]) throw new Error(`Unexpected private tag ${tagCell}`);
  const group = match[1].toUpperCase();
  const element = match[2].toUpperCase();
  if (Number.parseInt(group, 16) % 2 !== 1) throw new Error(`${tagCell} is not private`);
  if (creator === "") throw new Error(`${tagCell} has no private creator`);
  if (vr in SAFE_PRIVATE_EXCLUDED_VRS) {
    excluded++;
    return [];
  }
  if (!/^[A-Z]{2}$/.test(vr)) throw new Error(`${tagCell} ${creator}: unexpected VR ${vr}`);
  const key = `${group}|${creator}|${element}`;
  if (safeKeys.has(key)) throw new Error(`Table E.3.10-1 repeats ${key}`);
  safeKeys.add(key);
  return [{ group, creator, element, vr, meaning }];
});
safePrivate.sort((a, b) =>
  a.group !== b.group
    ? a.group < b.group
      ? -1
      : 1
    : a.creator !== b.creator
      ? a.creator < b.creator
        ? -1
        : 1
      : a.element < b.element
        ? -1
        : 1,
);

const out = `// Generated by packages/deid/scripts/gen-rules.ts from DICOM PS3.15 Table E.1-1 and the PS3.6
// registries, edition ${EDITION}. Do not edit; run \`make gen\`.

/** The edition of the standard these rules come from, and the exact source files. */
export const STANDARD = {
  edition: "${EDITION}",
  sources: [
${Object.values(SOURCES)
  .map(({ url, sha256 }) => `    { url: "${url}", sha256: "${sha256}" },`)
  .join("\n")}
  ],
} as const;

/** Action codes of Table E.1-1a. */
export type ActionCode = ${ACTION_CODES.map((code) => JSON.stringify(code)).join(" | ")};

/** The option columns of Table E.1-1, in table order. */
export const OPTION_COLUMNS = [
${OPTION_COLUMNS.map(([title, id]) => `  "${id}", // ${title}`).join("\n")}
] as const;
export type OptionColumn = (typeof OPTION_COLUMNS)[number];

export interface AnnexERule {
  /** Eight uppercase hex digits; \`x\` marks a digit of a repeating group; \`private\` is every private attribute. */
  readonly tag: string;
  /** The PS3.6 keyword (empty for private attributes). */
  readonly keyword: string;
  /** The PS3.6 VR, such as \`DA\` or \`US or SS\` (empty when it varies). */
  readonly vr: string;
  /** The Basic Profile's action. */
  readonly basic: ActionCode;
  /** The actions of the options that change it. */
  readonly options: { readonly [option in OptionColumn]?: ActionCode };
}

/** Table E.1-1, in table order. */
export const RULES: readonly AnnexERule[] = [
${rules.map((rule) => `  ${JSON.stringify(rule)},`).join("\n")}
];

/** A reviewed rule for an attribute Table E.1-1 does not list, with the reason it is removed. */
export interface SupplementaryRule extends AnnexERule {
  readonly reason: string;
}

/**
 * Supplementary rules (scripts/gen-rules.ts \`SUPPLEMENT\`): attributes Table E.1-1 does not list
 * whose values identify, and every person name of the PS3.6 registries it does not list; by tag.
 */
export const SUPPLEMENTARY_RULES: readonly SupplementaryRule[] = [
${supplementary.map((rule) => `  ${JSON.stringify(rule)},`).join("\n")}
];

/** A private attribute PS3.15 Table E.3.10-1 lists as safe. */
export interface SafePrivateAttribute {
  /** The odd group, four uppercase hex digits. */
  readonly group: string;
  /** The Private Creator its block must be reserved for, exactly. */
  readonly creator: string;
  /** The element's low byte within the block (\`xx\` in \`(gggg,xxee)\`), two uppercase hex digits. */
  readonly element: string;
  readonly vr: string;
  readonly meaning: string;
}

/**
 * PS3.15 Table E.3.10-1 (Safe Private Attributes), by group, creator and element, without the
 * rows whose values cannot be checked (scripts/gen-rules.ts \`SAFE_PRIVATE_EXCLUDED_VRS\`: ${excluded} rows
 * of opaque bytes or no VR).
 */
export const SAFE_PRIVATE: readonly SafePrivateAttribute[] = [
${safePrivate.map((row) => `  ${JSON.stringify(row)},`).join("\n")}
];
`;
await mkdir(path.dirname(outFile), { recursive: true });
await writeFile(outFile, out);
console.log(
  `${path.relative(process.cwd(), outFile)}: ${rules.length} rules, ${supplementary.length} supplementary and ${safePrivate.length} safe private (${excluded} left out) (DICOM ${EDITION})`,
);
