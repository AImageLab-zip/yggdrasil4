import {
  type AnnotationTypePlugin,
  itemGuidelines,
  type PayloadProblem,
  specsSchema,
} from "@yggdrasil/plugin-api";
import type {
  ClassificationBooleanBody,
  ClassificationBooleanConfig,
  ClassificationMultiBody,
  ClassificationMultiConfig,
  ClassificationOrdinalBody,
  ClassificationOrdinalConfig,
  ClassificationSingleBody,
  ClassificationSingleConfig,
} from "@yggdrasil/specs";
import { MultipleChoiceEditor, OrdinalScaleEditor, SingleChoiceEditor } from "./editors.tsx";
import {
  MultipleChoiceInput,
  OrdinalScaleInput,
  SingleChoiceInput,
  YesNoInput,
} from "./inputs.tsx";
import { booleanKeys, multiKeys, ordinalKeys, singleKeys } from "./keys.ts";

// Classifications answer about a whole target: any level, no selector geometry.
const levels = ["patient", "study", "series", "asset", "region"] as const;
const selector = { required: false };

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

const unknown = (ids: readonly { id: string }[], id: string, pointer: string, code: string) =>
  ids.some((option) => option.id === id) ? [] : [{ pointer, code }];

/** `ygg.classification.single@1`: exactly one option. */
export const singleChoice: AnnotationTypePlugin<
  ClassificationSingleBody,
  ClassificationSingleConfig
> = {
  id: "ygg.classification.single",
  version: "1.0.0",
  name: "Single choice",
  body: specsSchema("urn:ygg:schema:types:ygg.classification.single:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.classification.single:config:1"),
  levels,
  selector,
  validate: (body, config) => unknown(config.options, body.choice, "/choice", "unknown-option"),
  conditionValue: (body) => body.choice,
  references: { defined: (config) => ids(config.options), used: (body) => [body.choice] },
  guidelines: itemGuidelines("options"),
  aggregation: "majority-vote",
  numberKeys: singleKeys,
  input: SingleChoiceInput,
  configEditor: SingleChoiceEditor,
};

/** `ygg.classification.multi@1`: any subset of the options, within the config's bounds. */
export const multipleChoice: AnnotationTypePlugin<
  ClassificationMultiBody,
  ClassificationMultiConfig
> = {
  id: "ygg.classification.multi",
  version: "1.0.0",
  name: "Multiple choice",
  body: specsSchema("urn:ygg:schema:types:ygg.classification.multi:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.classification.multi:config:1"),
  levels,
  selector,
  validate: (body, config) => {
    const problems: PayloadProblem[] = body.choices.flatMap((choice, index) =>
      unknown(config.options, choice, `/choices/${index}`, "unknown-option"),
    );
    const count = body.choices.length;
    if (count < (config.minSelected ?? 0)) problems.push({ pointer: "/choices", code: "too-few" });
    if (count > (config.maxSelected ?? config.options.length)) {
      problems.push({ pointer: "/choices", code: "too-many" });
    }
    return problems;
  },
  conditionValue: (body) => body.choices,
  references: { defined: (config) => ids(config.options), used: (body) => body.choices },
  guidelines: itemGuidelines("options"),
  aggregation: "majority-vote",
  numberKeys: multiKeys,
  input: MultipleChoiceInput,
  configEditor: MultipleChoiceEditor,
};

/** `ygg.classification.boolean@1`: yes or no. It has nothing to configure, so no config editor. */
export const yesNo: AnnotationTypePlugin<ClassificationBooleanBody, ClassificationBooleanConfig> = {
  id: "ygg.classification.boolean",
  version: "1.0.0",
  name: "Yes or no",
  body: specsSchema("urn:ygg:schema:types:ygg.classification.boolean:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.classification.boolean:config:1"),
  levels,
  selector,
  conditionValue: (body) => body.value,
  aggregation: "majority-vote",
  numberKeys: booleanKeys,
  input: YesNoInput,
};

/** `ygg.classification.ordinal@1`: one level of an ordered scale (Likert, BI-RADS, PI-RADS). */
export const ordinalScale: AnnotationTypePlugin<
  ClassificationOrdinalBody,
  ClassificationOrdinalConfig
> = {
  id: "ygg.classification.ordinal",
  version: "1.0.0",
  name: "Ordinal scale",
  body: specsSchema("urn:ygg:schema:types:ygg.classification.ordinal:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.classification.ordinal:config:1"),
  levels,
  selector,
  validate: (body, config) => unknown(config.scale, body.level, "/level", "unknown-level"),
  conditionValue: (body) => body.level,
  references: { defined: (config) => ids(config.scale), used: (body) => [body.level] },
  guidelines: itemGuidelines("scale"),
  aggregation: "median",
  numberKeys: ordinalKeys,
  input: OrdinalScaleInput,
  configEditor: OrdinalScaleEditor,
};

export const classificationTypes = [singleChoice, multipleChoice, yesNo, ordinalScale] as const;
export { OptionsEditor, type OptionsEditorProps } from "./OptionsEditor.tsx";
