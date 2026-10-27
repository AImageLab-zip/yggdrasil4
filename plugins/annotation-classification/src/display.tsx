/** The classification types' answers as text: what the task panel shows outside annotation mode. */
import type { DisplayProps, TextLookup } from "@yggdrasil/plugin-api";
import type {
  ClassificationBooleanBody,
  ClassificationBooleanConfig,
  ClassificationMultiBody,
  ClassificationMultiConfig,
  ClassificationOrdinalBody,
  ClassificationOrdinalConfig,
  ClassificationSingleBody,
  ClassificationSingleConfig,
  Name,
} from "@yggdrasil/specs";
import { useIntl } from "react-intl";
import { messages } from "./inputs.tsx";

/** An option's or level's name; an ID no longer in the config as it is. */
const nameOf = (items: readonly { id: string; name: Name }[], id: string, text: TextLookup) => {
  const item = items.find((candidate) => candidate.id === id);
  return item ? text(item.name) : id;
};

export function SingleChoiceDisplay({
  config,
  value,
  text,
}: DisplayProps<ClassificationSingleBody, ClassificationSingleConfig>) {
  return <span>{nameOf(config.options, value.choice, text)}</span>;
}

/** The chosen options in option order, one per line. */
export function MultipleChoiceDisplay({
  config,
  value,
  text,
}: DisplayProps<ClassificationMultiBody, ClassificationMultiConfig>) {
  return (
    <ul className="flex flex-col gap-0.5">
      {value.choices.map((id) => (
        <li key={id}>{nameOf(config.options, id, text)}</li>
      ))}
    </ul>
  );
}

export function YesNoDisplay({
  value,
}: DisplayProps<ClassificationBooleanBody, ClassificationBooleanConfig>) {
  const intl = useIntl();
  return <span>{intl.formatMessage(value.value ? messages.yes : messages.no)}</span>;
}

export function OrdinalScaleDisplay({
  config,
  value,
  text,
}: DisplayProps<ClassificationOrdinalBody, ClassificationOrdinalConfig>) {
  return <span>{nameOf(config.scale, value.level, text)}</span>;
}
