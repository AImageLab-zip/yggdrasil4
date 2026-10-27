/** The value types' answers as text: what the task panel shows outside annotation mode. */
import type { DisplayProps } from "@yggdrasil/plugin-api";
import type {
  ValueNumberBody,
  ValueNumberConfig,
  ValueTextBody,
  ValueTextConfig,
} from "@yggdrasil/specs";
import { useIntl } from "react-intl";

/** The number in the reader's locale, with the task's unit. */
export function NumberDisplay({ config, value }: DisplayProps<ValueNumberBody, ValueNumberConfig>) {
  const intl = useIntl();
  const n = intl.formatNumber(value.value, { maximumFractionDigits: 10 });
  return (
    <span>
      {n}
      {config.unit && <span className="ms-1 font-mono text-fg-muted">{config.unit}</span>}
    </span>
  );
}

/** The text with its line breaks. */
export function TextDisplay({ value }: DisplayProps<ValueTextBody, ValueTextConfig>) {
  return <span className="whitespace-pre-wrap">{value.text}</span>;
}
