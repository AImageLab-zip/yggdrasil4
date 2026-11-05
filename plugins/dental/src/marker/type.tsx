/** @jsxImportSource @yggdrasil/plugin-api */
/**
 * `it.unimore.aimagelab.dental.tooth-marker@1`: a point on an image or a volume slice, labelled
 * with an FDI tooth number. A shape type: the host's viewers draw it with their point tool (its
 * `shape`), its labels are the teeth of the task's dentition, and its `input` changes which tooth
 * a placed point marks. A marker names its tooth by the same FDI number the odontogram's chart
 * keys its teeth by, so a series-level marker task can show only when the patient's chart holds
 * a status (show-if on the odontogram task; see the README).
 */
import type {
  AnnotationTypePlugin,
  ConfigEditorProps,
  DisplayProps,
  InputProps,
  PayloadProblem,
} from "@yggdrasil/plugin-api";
import { host, type PluginHost } from "@yggdrasil/plugin-api/author";
import { messages, useT } from "../i18n.ts";
import { DentitionPicker } from "../odontogram/components.tsx";
import { DENTITIONS, type Dentition, isTooth, type Tooth, teethOf, toothColor } from "../teeth.ts";

export const MARKER_ID = "it.unimore.aimagelab.dental.tooth-marker";

/** A marker's body: the tooth it marks. The point itself is the annotation's selector. */
export interface MarkerBody {
  readonly label: Tooth;
}

/** A marker task's settings: which teeth its labels are. */
export interface MarkerConfig {
  readonly dentition: Dentition;
}

const isObject = (data: unknown): data is Record<string, unknown> =>
  typeof data === "object" && data !== null && !Array.isArray(data);

export function markerBodyProblems(data: unknown): PayloadProblem[] {
  if (!isObject(data)) return [{ pointer: "", code: "type" }];
  const problems: PayloadProblem[] = Object.keys(data)
    .filter((key) => key !== "label")
    .map((key) => ({ pointer: `/${key}`, code: "additionalProperties" }));
  if (typeof data.label !== "string" || !isTooth(data.label)) {
    problems.push({ pointer: "/label", code: "enum", detail: "an FDI tooth number" });
  }
  return problems;
}

export function markerConfigProblems(data: unknown): PayloadProblem[] {
  if (!isObject(data)) return [{ pointer: "", code: "type" }];
  const problems: PayloadProblem[] = Object.keys(data)
    .filter((key) => key !== "dentition")
    .map((key) => ({ pointer: `/${key}`, code: "additionalProperties" }));
  if (!DENTITIONS.includes(data.dentition as Dentition)) {
    problems.push({ pointer: "/dentition", code: "enum" });
  }
  return problems;
}

/** The shape's labels: one per tooth of the dentition, coloured by quadrant. */
export const markerLabels = (config: MarkerConfig) =>
  teethOf(config.dentition).map((tooth) => ({ id: tooth, name: tooth, color: toothColor(tooth) }));

/** Which tooth a placed point marks: a picker of the dentition's teeth. */
function MarkerInput(props: InputProps<MarkerBody, MarkerConfig>) {
  const { Select, SelectItem } = host().ui;
  const { t } = useT();
  const { config, value, onChange, label, required, disabled, errorMessage } = props;
  return (
    <Select
      label={label}
      selectedKey={value?.label ?? null}
      onSelectionChange={(key) => onChange(key === null ? undefined : { label: String(key) })}
      isRequired={required}
      isDisabled={disabled}
      isInvalid={errorMessage !== undefined}
      errorMessage={errorMessage}
      data-guide="dental-marker-tooth"
    >
      {teethOf(config.dentition).map((tooth) => (
        <SelectItem key={tooth} id={tooth} textValue={t(messages.tooth, { tooth })}>
          {t(messages.tooth, { tooth })}
        </SelectItem>
      ))}
    </Select>
  );
}

function MarkerDisplay({ value }: DisplayProps<MarkerBody, MarkerConfig>) {
  const { t } = useT();
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
      <span
        aria-hidden
        style={{
          inlineSize: "0.75rem",
          blockSize: "0.75rem",
          borderRadius: "9999px",
          backgroundColor: toothColor(value.label),
        }}
      />
      {t(messages.tooth, { tooth: value.label })}
    </span>
  );
}

function MarkerEditor({ value, onChange }: ConfigEditorProps<MarkerConfig>) {
  return (
    <DentitionPicker value={value.dentition} onChange={(dentition) => onChange({ dentition })} />
  );
}

export function markerType(h: PluginHost): AnnotationTypePlugin<MarkerBody, MarkerConfig> {
  return {
    id: MARKER_ID,
    version: "1.0.0",
    name: "Tooth marker (FDI)",
    description:
      "A point on an image or a volume slice, labelled with the FDI number of the tooth it marks.",
    example: "Where tooth 36 is on a panoramic radiograph",
    body: h.api.schemaCheck<MarkerBody>(`urn:${MARKER_ID}:body:1`, markerBodyProblems),
    config: h.api.schemaCheck<MarkerConfig>(`urn:${MARKER_ID}:config:1`, markerConfigProblems),
    defaultConfig: { dentition: "permanent" },
    levels: ["series", "asset"],
    // A catalog type cannot add itself to built-in modality descriptors, so it names them: 2D
    // images (panoramic, intraoral radiographs) and volumes (CBCT), whose viewers draw points.
    modalities: ["ygg.image2d@1", "ygg.volume@1"],
    selector: { required: true, geometry: "Point" },
    shape: {
      geometry: "Point",
      kind: "point",
      labels: markerLabels,
      body: (label) => ({ label }),
      label: (body) => body.label,
    },
    validate: (body, config) =>
      teethOf(config.dentition).includes(body.label)
        ? []
        : [{ pointer: "/label", code: "tooth-not-in-dentition" }],
    // The labels are config IDs bodies use: narrowing the dentition counts the markers it drops.
    references: {
      defined: (config) => teethOf(config.dentition),
      used: (body) => [body.label],
      rename: (body, map) => ({ label: h.api.renamed(body.label, map) }),
    },
    aggregation: "none",
    // Two readers' markers are compared by the distance between their points of the same tooth;
    // the host measures it on the selectors, so no `of`.
    compare: { measure: "distance" },
    // How many teeth a reader marked: each marker counts one, under its tooth.
    extent: { kind: "count", of: (body) => [{ label: body.label, value: 1, unit: "1" }] },
    input: MarkerInput,
    display: MarkerDisplay,
    configEditor: MarkerEditor,
  };
}
