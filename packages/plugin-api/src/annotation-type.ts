import {
  type DocumentSchemaId,
  type Name,
  type SchemaTypes,
  type Selector,
  type Task,
  type ValidationResult,
  validate,
} from "@yggdrasil/specs";
import type { ComponentType } from "react";

export type TaskLevel = Task["level"];

/** A selector geometry type (`specs/annotation/selectors-v1`). */
export type GeometryType = "Point" | "Box" | "Polygon";

/** The value a show-if condition compares (`specs/README.md`, Show-if conditions). */
export type ConditionValue = string | number | boolean | readonly string[];

/**
 * An annotation-type plugin (spec §6, layer 1). Built-in and third-party types implement the same
 * contract; `Body` and `Config` are the types their schemas describe.
 */
export interface AnnotationTypePlugin<Body = unknown, Config = unknown> {
  /** Plugin ID; manifests refer to the type as `id@<major of version>`. */
  readonly id: string;
  readonly version: string;
  /** English display name; the plugin supplies translations. */
  readonly name: string;
  /** The body schema and its validator. */
  readonly body: SchemaCheck<Body>;
  /** The task-config schema and its validator. */
  readonly config: SchemaCheck<Config>;
  /** Task levels the type may be configured at: the target kinds it allows (region → annotation). */
  readonly levels: readonly TaskLevel[];
  readonly selector: SelectorRule;
  /** Checks that need the task config, such as option IDs existing (payload rule 1). */
  readonly validate?: (body: Body, config: Config) => readonly PayloadProblem[];
  /** The value show-if conditions compare; types without one cannot be referenced. */
  readonly conditionValue?: (body: Body) => ConditionValue | undefined;
  /**
   * The config's IDs that bodies refer to (options, levels, labels). Manifest rule 6 keeps those
   * in use: before publishing a version without some of them, the wizard decrypts the task's
   * annotations and counts the bodies that use them (WP-16b). Types with no such IDs leave it out.
   */
  readonly references?: References<Body, Config>;
  /** How several readers' annotations combine, for example `majority-vote`, `median`, `staple`. */
  readonly aggregation: string;
  /** Form control or drawing tool (WP-13b, WP-27, WP-28). */
  readonly input?: ComponentType<InputProps<Body, Config>>;
  /** Wizard editor for the task config (WP-13b, WP-16). */
  readonly configEditor?: ComponentType<ConfigEditorProps<Config>>;
  /** Draws saved annotations in a viewer (WP-27, WP-28). */
  readonly overlay?: OverlayRenderer<Body, Config>;
}

/** The IDs a task config defines for bodies to use, and those a body uses (manifest rule 6). */
export interface References<Body, Config> {
  /** Every ID of `config` that a body may name. */
  readonly defined: (config: Config) => readonly string[];
  /** The IDs of the config that `body` names. */
  readonly used: (body: Body) => readonly string[];
}

/** A JSON Schema `$id` and a validator for it that compiles nothing at runtime. */
export interface SchemaCheck<T> {
  readonly schema: string;
  readonly validate: (data: unknown) => ValidationResult<T>;
}

/** A check against one of the schemas in `@yggdrasil/specs`. */
export function specsSchema<K extends DocumentSchemaId>(schema: K): SchemaCheck<SchemaTypes[K]> {
  return { schema, validate: (data) => validate(schema, data) };
}

/**
 * Which selectors a payload may carry (payload rule 2). With `geometry`, a selector with that
 * geometry is required; without, the selector designates a whole frame or volume and has none.
 */
export interface SelectorRule {
  readonly required: boolean;
  readonly geometry?: GeometryType;
  /** Selector spaces allowed; any when omitted. */
  readonly spaces?: readonly Selector["space"][];
}

/** A payload rule violation. `pointer` is a JSON pointer into the payload; `code` is stable. */
export interface PayloadProblem {
  readonly pointer: string;
  readonly code: string;
  /** Developer-facing detail (English), never shown as is. */
  readonly detail?: string;
}

/**
 * Display text for a manifest `Name` or `Text` (`specs/README.md`): the plaintext, the decrypted
 * text of an `EncryptedText`, or a placeholder while it cannot be decrypted. The host supplies it.
 */
export type TextLookup = (text: Name) => string;

/**
 * Props of a type's form control. `undefined` is unanswered: a control reports it when its
 * value is cleared rather than producing a body its schema rejects (an empty text or selection).
 */
export interface InputProps<Body, Config> {
  readonly config: Config;
  readonly value: Body | undefined;
  readonly onChange: (value: Body | undefined) => void;
  /** The field's name, already resolved for display. */
  readonly label: string;
  readonly required: boolean;
  readonly disabled?: boolean;
  /** Why the value is invalid or missing, already localized by the host; shown with the field. */
  readonly errorMessage?: string;
  /** Resolves option and level names from the config. */
  readonly text: TextLookup;
}

/**
 * Props of a type's task-config editor. It reports every edit, including configs that are not
 * yet valid; the host validates them against the type's config schema. Names it edits become
 * plaintext strings; an encrypted name it leaves alone stays as it was.
 */
export interface ConfigEditorProps<Config> {
  readonly value: Config;
  readonly onChange: (value: Config) => void;
  readonly text: TextLookup;
}

/** A saved annotation as an overlay shows it. */
export interface OverlayItem<Body> {
  readonly id: string;
  readonly body: Body;
  readonly selector?: Selector;
  /** The reader's own annotation, as opposed to another reader's. */
  readonly own: boolean;
}

/**
 * Draws annotations into a viewer. The core assumes no rendering library, so the viewport is the
 * viewer's own handle; `mount` returns a function that removes what it drew.
 */
export interface OverlayRenderer<Body, Config> {
  mount(viewport: unknown, config: Config, items: readonly OverlayItem<Body>[]): () => void;
}
