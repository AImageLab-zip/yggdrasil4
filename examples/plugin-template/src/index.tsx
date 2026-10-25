/** @jsxImportSource @yggdrasil/plugin-api */
/**
 * A template catalog plugin: the annotation type `org.example.rating@1`, a rating from
 * one star to a task's maximum, at any level. Copy this package, change the IDs to your own
 * namespace, and build it (`pnpm build`): `dist/` then holds the two files a superadmin adds in the
 * console's Plugins section. The landing site's guide "Writing a task plugin" walks through it.
 *
 * The module imports types and the authoring kit only: React, the design system and React Intl
 * are the app's, from `host()`.
 */
import type {
  AnnotationTypePlugin,
  ConfigEditorProps,
  InputProps,
  PayloadProblem,
} from "@yggdrasil/plugin-api";
import { definePlugin, host, type PluginHost } from "@yggdrasil/plugin-api/author";

/** A reader's answer: how many stars. */
export interface RatingBody {
  readonly stars: number;
}

/** A task's settings: the most stars a reader can give (2 to 10). */
export interface RatingConfig {
  readonly max: number;
}

const isObject = (data: unknown): data is Record<string, unknown> =>
  typeof data === "object" && data !== null && !Array.isArray(data);

const isInteger = (value: unknown, low: number, high: number): value is number =>
  Number.isInteger(value) && (value as number) >= low && (value as number) <= high;

/** Problems of a body, as JSON Schema would find them ({stars: integer 1–10}, nothing else). */
export function bodyProblems(data: unknown): PayloadProblem[] {
  if (!isObject(data)) return [{ pointer: "", code: "type", detail: "not an object" }];
  const problems: PayloadProblem[] = [];
  if (!isInteger(data.stars, 1, 10)) {
    problems.push({ pointer: "/stars", code: "stars", detail: "an integer from 1 to 10" });
  }
  for (const key of Object.keys(data)) {
    if (key !== "stars") problems.push({ pointer: `/${key}`, code: "additionalProperties" });
  }
  return problems;
}

/** Problems of a task config ({max: integer 2–10}, nothing else). */
export function configProblems(data: unknown): PayloadProblem[] {
  if (!isObject(data)) return [{ pointer: "", code: "type", detail: "not an object" }];
  const problems: PayloadProblem[] = [];
  if (!isInteger(data.max, 2, 10)) {
    problems.push({ pointer: "/max", code: "max", detail: "an integer from 2 to 10" });
  }
  for (const key of Object.keys(data)) {
    if (key !== "max") problems.push({ pointer: `/${key}`, code: "additionalProperties" });
  }
  return problems;
}

const messages = {
  stars: {
    id: "org.example.rating.stars",
    defaultMessage: "{count, plural, one {# star} other {# stars}}",
  },
  max: { id: "org.example.rating.max", defaultMessage: "Most stars" },
  maxHelp: {
    id: "org.example.rating.maxHelp",
    defaultMessage: "Readers give from one star to this many (2 to 10).",
  },
};

/** The reader's control: one radio button per star count. */
function RatingInput({
  config,
  value,
  onChange,
  label,
  required,
  disabled,
  errorMessage,
}: InputProps<RatingBody, RatingConfig>) {
  const { RadioGroup, Radio } = host().ui;
  const intl = host().intl.useIntl();
  const counts = Array.from({ length: config.max }, (_, index) => index + 1);
  return (
    <RadioGroup
      label={label}
      orientation="horizontal"
      value={value ? String(value.stars) : null}
      onChange={(picked) => onChange(picked ? { stars: Number(picked) } : undefined)}
      isRequired={required}
      isDisabled={disabled}
      isInvalid={errorMessage !== undefined}
      errorMessage={errorMessage}
      data-guide="rating-input"
    >
      {counts.map((count) => (
        <Radio
          key={count}
          value={String(count)}
          aria-label={intl.formatMessage(messages.stars, { count })}
        >
          {"★".repeat(count)}
        </Radio>
      ))}
    </RadioGroup>
  );
}

/** The wizard's editor of a task's settings. */
function RatingEditor({ value, onChange }: ConfigEditorProps<RatingConfig>) {
  const { NumberField } = host().ui;
  const intl = host().intl.useIntl();
  return (
    <NumberField
      label={intl.formatMessage(messages.max)}
      description={intl.formatMessage(messages.maxHelp)}
      minValue={2}
      maxValue={10}
      step={1}
      value={value.max}
      onChange={(max) => onChange({ max })}
    />
  );
}

/** The type, built from the host's runtime (`schemaCheck`, `median`). */
export function ratingType(h: PluginHost): AnnotationTypePlugin<RatingBody, RatingConfig> {
  return {
    id: "org.example.rating",
    version: "1.0.0",
    name: "Star rating",
    body: h.api.schemaCheck<RatingBody>("urn:org.example.rating:body:1", bodyProblems),
    config: h.api.schemaCheck<RatingConfig>("urn:org.example.rating:config:1", configProblems),
    defaultConfig: { max: 5 },
    levels: ["patient", "study", "series", "asset"],
    // Built-in modalities whose series-level tasks may use the type.
    modalities: ["ygg.image2d@1", "ygg.volume@1", "ygg.video@1", "ygg.slide@1"],
    selector: { required: false },
    validate: (body, config) =>
      body.stars > config.max ? [{ pointer: "/stars", code: "above-max" }] : [],
    conditionValue: (body) => body.stars,
    aggregation: "median",
    consensus: (bodies, rule) => {
      if (rule !== "median") return undefined;
      const stars = h.api.median(bodies.map((body) => body.stars));
      return stars === undefined ? undefined : { stars: Math.round(stars) };
    },
    // Readers are compared on an interval scale (ICC, Krippendorff's alpha), so no `compare`.
    agreement: { scale: "interval", value: (body) => body.stars },
    // How large an answer is: here the stars given, which the statistics page sums and compares.
    extent: { kind: "count", of: (body) => [{ value: body.stars, unit: "1" }] },
    numberKeys: {
      count: (config) => Math.min(config.max, 10),
      pick: (_config, _value, index) => ({ stars: index + 1 }),
    },
    input: RatingInput,
    configEditor: RatingEditor,
  };
}

export default definePlugin((h) => ({ annotationTypes: [ratingType(h)] }));
