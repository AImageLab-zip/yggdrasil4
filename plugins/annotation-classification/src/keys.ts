import type { NumberKeys } from "@yggdrasil/plugin-api";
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

/** Digits 1–9, then 0 for the tenth option. */
const reach = (count: number) => Math.min(count, 10);

/** Single choice: the key picks its option. */
export const singleKeys: NumberKeys<ClassificationSingleBody, ClassificationSingleConfig> = {
  count: (config) => reach(config.options.length),
  pick: (config, value, index) => {
    const option = config.options[index];
    return option ? { choice: option.id } : value;
  },
};

/** Multiple choice: the key toggles its option; choices stay in option order. */
export const multiKeys: NumberKeys<ClassificationMultiBody, ClassificationMultiConfig> = {
  count: (config) => reach(config.options.length),
  pick: (config, value, index) => {
    const id = config.options[index]?.id;
    if (!id) return value;
    const chosen = value?.choices ?? [];
    const next = chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id];
    return multiBody(config, next);
  },
};

/** The body of a selection, in option order; an empty one is unanswered. */
export function multiBody(
  config: ClassificationMultiConfig,
  ids: readonly string[],
): ClassificationMultiBody | undefined {
  const choices = config.options.filter((o) => ids.includes(o.id)).map((o) => o.id);
  return choices.length > 0 ? { choices } : undefined;
}

/** Yes or no: 1 is yes, 2 is no. */
export const booleanKeys: NumberKeys<ClassificationBooleanBody, ClassificationBooleanConfig> = {
  count: () => 2,
  pick: (_config, value, index) => (index < 2 ? { value: index === 0 } : value),
};

/** Ordinal scale: the key picks its level, lowest first. */
export const ordinalKeys: NumberKeys<ClassificationOrdinalBody, ClassificationOrdinalConfig> = {
  count: (config) => reach(config.scale.length),
  pick: (config, value, index) => {
    const level = config.scale[index];
    return level ? { level: level.id } : value;
  },
};
