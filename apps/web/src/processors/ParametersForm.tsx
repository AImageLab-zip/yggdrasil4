/** A job's parameters as a form rendered from the descriptor's JSON Schema (`parameters.ts`). */
import {
  Checkbox,
  CheckboxGroup,
  NumberField,
  Select,
  SelectItem,
  TextArea,
  TextField,
} from "@yggdrasil/ui";
import { useState } from "react";
import { defineMessage, defineMessages, type MessageDescriptor, useIntl } from "react-intl";
import {
  type ParameterField,
  type ParameterForm,
  type ParameterProblem,
  parseStrings,
} from "./parameters.ts";

const messages = defineMessages({
  none: { id: "processors.parameters.none", defaultMessage: "This processor takes no parameters." },
  json: { id: "processors.parameters.json", defaultMessage: "Parameters (JSON)" },
  jsonHelp: {
    id: "processors.parameters.jsonHelp",
    defaultMessage: "An object, as the processor's parameter schema defines it.",
  },
  notObject: { id: "processors.parameters.notObject", defaultMessage: "Enter a JSON object." },
  notSet: { id: "processors.parameters.notSet", defaultMessage: "Not set" },
  commas: { id: "processors.parameters.commas", defaultMessage: "Separate values with commas." },
});

const problemMessages = defineMessages({
  required: { id: "processors.parameters.required", defaultMessage: "Required." },
  type: { id: "processors.parameters.type", defaultMessage: "Not a valid value." },
  integer: { id: "processors.parameters.integer", defaultMessage: "Enter a whole number." },
  minimum: { id: "processors.parameters.minimum", defaultMessage: "Too small." },
  maximum: { id: "processors.parameters.maximum", defaultMessage: "Too large." },
  length: { id: "processors.parameters.length", defaultMessage: "Wrong length." },
  option: { id: "processors.parameters.option", defaultMessage: "Pick one of the options." },
  tooFew: { id: "processors.parameters.tooFew", defaultMessage: "Too few values." },
  tooMany: { id: "processors.parameters.tooMany", defaultMessage: "Too many values." },
  duplicate: { id: "processors.parameters.duplicate", defaultMessage: "A value is listed twice." },
}) satisfies Record<ParameterProblem, MessageDescriptor>;

const defaultMessage = defineMessage<{ value: string }>({
  id: "processors.parameters.default",
  defaultMessage: "Default: {value}",
});

export interface ParametersFormProps {
  form: ParameterForm;
  values: Readonly<Record<string, unknown>>;
  onChange: (values: Record<string, unknown>) => void;
  problems: ReadonlyMap<string, ParameterProblem>;
  /** Show problems (after the first attempt to run). */
  showProblems: boolean;
  /** For the JSON editor: whether its text is an object. */
  onJsonValid?: (valid: boolean) => void;
}

/**
 * A list of free strings as one text field, its values separated by commas. The field keeps the
 * text as typed (a trailing comma, spaces) while it still reads as the list; a list set from
 * outside (another processor's defaults) shows as its values.
 */
function StringsField({
  field,
  value,
  onChange,
  description,
  errorMessage,
}: {
  field: ParameterField;
  value: readonly string[];
  onChange: (value: string[]) => void;
  description: string | undefined;
  errorMessage: string | undefined;
}) {
  const [text, setText] = useState(() => value.join(", "));
  const typed = parseStrings(text);
  const current = typed.length === value.length && typed.every((item, i) => item === value[i]);
  return (
    <TextField
      label={field.label}
      description={description}
      value={current ? text : value.join(", ")}
      onChange={(next) => {
        setText(next);
        onChange(parseStrings(next));
      }}
      isRequired={field.required}
      isInvalid={!!errorMessage}
      errorMessage={errorMessage}
      data-guide={`parameter-${field.key}`}
    />
  );
}

function Field({
  field,
  value,
  onChange,
  problem,
}: {
  field: ParameterField;
  value: unknown;
  onChange: (value: unknown) => void;
  problem: ParameterProblem | undefined;
}) {
  const intl = useIntl();
  const errorMessage = problem ? intl.formatMessage(problemMessages[problem]) : undefined;
  const description =
    [
      field.description,
      field.default !== undefined &&
        intl.formatMessage(defaultMessage, { value: JSON.stringify(field.default) }),
    ]
      .filter(Boolean)
      .join(" · ") || undefined;
  const guide = `parameter-${field.key}`;
  switch (field.kind) {
    case "boolean":
      return (
        <Checkbox isSelected={value === true} onChange={onChange} data-guide={guide}>
          {field.label}
        </Checkbox>
      );
    case "number":
    case "integer":
      return (
        <NumberField
          label={field.label}
          description={description}
          value={typeof value === "number" ? value : Number.NaN}
          onChange={(next) => onChange(Number.isNaN(next) ? undefined : next)}
          isRequired={field.required}
          isInvalid={!!problem}
          errorMessage={errorMessage}
          formatOptions={{ useGrouping: false, maximumFractionDigits: 10 }}
          data-guide={guide}
        />
      );
    case "string":
      return (
        <TextField
          label={field.label}
          description={description}
          value={typeof value === "string" ? value : ""}
          onChange={(next) => onChange(next === "" ? undefined : next)}
          isRequired={field.required}
          isInvalid={!!problem}
          errorMessage={errorMessage}
          data-guide={guide}
        />
      );
    case "enum": {
      const options = field.options ?? [];
      const items = [
        ...(field.required ? [] : [{ id: "", name: intl.formatMessage(messages.notSet) }]),
        ...options.map((option, i) => ({ id: String(i), name: String(option) })),
      ];
      const index = options.indexOf(value as string | number | boolean);
      return (
        <Select
          label={field.label}
          description={description}
          items={items}
          selectedKey={index >= 0 ? String(index) : ""}
          onSelectionChange={(key) =>
            onChange(key === "" || key === null ? undefined : options[Number(key)])
          }
          isRequired={field.required}
          isInvalid={!!problem}
          errorMessage={errorMessage}
          data-guide={guide}
        >
          {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
        </Select>
      );
    }
    case "strings": {
      const list = Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string")
        : [];
      const options = field.itemOptions;
      if (!options) {
        return (
          <StringsField
            field={field}
            value={list}
            onChange={onChange}
            description={[description, intl.formatMessage(messages.commas)]
              .filter(Boolean)
              .join(" · ")}
            errorMessage={errorMessage}
          />
        );
      }
      return (
        <CheckboxGroup
          label={field.label}
          description={description}
          value={list}
          // In the schema's order, whatever the order of the ticks.
          onChange={(next) => onChange(options.filter((option) => next.includes(option)))}
          isRequired={field.required}
          isInvalid={!!problem}
          errorMessage={errorMessage}
          data-guide={guide}
        >
          {options.map((option) => (
            <Checkbox key={option} value={option}>
              {option}
            </Checkbox>
          ))}
        </CheckboxGroup>
      );
    }
  }
}

function JsonEditor({
  values,
  onChange,
  onJsonValid,
}: Pick<ParametersFormProps, "values" | "onChange" | "onJsonValid">) {
  const intl = useIntl();
  const [text, setText] = useState(() => JSON.stringify(values, null, 2));
  const [invalid, setInvalid] = useState(false);
  return (
    <TextArea
      label={intl.formatMessage(messages.json)}
      description={intl.formatMessage(messages.jsonHelp)}
      value={text}
      rows={6}
      isInvalid={invalid}
      errorMessage={intl.formatMessage(messages.notObject)}
      onChange={(next) => {
        setText(next);
        try {
          const parsed: unknown = JSON.parse(next);
          const ok = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
          setInvalid(!ok);
          onJsonValid?.(ok);
          if (ok) onChange(parsed as Record<string, unknown>);
        } catch {
          setInvalid(true);
          onJsonValid?.(false);
        }
      }}
      data-guide="parameters-json"
    />
  );
}

export function ParametersForm({
  form,
  values,
  onChange,
  problems,
  showProblems,
  onJsonValid,
}: ParametersFormProps) {
  const intl = useIntl();
  if (form.kind === "json") {
    return <JsonEditor values={values} onChange={onChange} onJsonValid={onJsonValid} />;
  }
  if (form.fields.length === 0) {
    return <p className="text-sm text-fg-muted">{intl.formatMessage(messages.none)}</p>;
  }
  return (
    <div className="flex flex-col gap-3" data-guide="parameters-form">
      {form.fields.map((field) => (
        <Field
          key={field.key}
          field={field}
          value={values[field.key]}
          problem={showProblems ? problems.get(field.key) : undefined}
          onChange={(value) => {
            const next = { ...values };
            if (value === undefined) delete next[field.key];
            else next[field.key] = value;
            onChange(next);
          }}
        />
      ))}
    </div>
  );
}
