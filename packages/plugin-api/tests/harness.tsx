/**
 * Test harness for annotation-type components (`@yggdrasil/plugin-api/testing`): renders a type's
 * input or config editor with live state inside an English `IntlProvider`.
 */
import { render } from "@testing-library/react";
import { useState } from "react";
import { IntlProvider } from "react-intl";
import { vi } from "vitest";
import type { AnnotationTypePlugin, TextLookup } from "../src/annotation-type.ts";
import { type AnnotationServices, AnnotationServicesContext } from "../src/services.ts";

/** Shows plaintext names as they are and encrypted ones as "Encrypted name". */
export const testText: TextLookup = (name) => (typeof name === "string" ? name : "Encrypted name");

/** Renders `type.input` labelled "Field"; returns the `onChange` spy. */
export function renderInput<Body, Config>(
  type: AnnotationTypePlugin<Body, Config>,
  config: Config,
  options: {
    required?: boolean;
    errorMessage?: string;
    initial?: Body;
    disabled?: boolean;
    /** The host's services (WP-84): what a task panel gives attachments, temporal and signal types. */
    services?: AnnotationServices;
  } = {},
) {
  const onChange = vi.fn<(value: Body | undefined) => void>();
  const Input = type.input;
  if (!Input) throw new Error(`${type.id} has no input`);
  // An arrow, not a hoisted function, so the check above narrows `Input` inside it.
  const Host = () => {
    const [value, setValue] = useState<Body | undefined>(options.initial);
    return (
      <Input
        config={config}
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        label="Field"
        required={options.required ?? false}
        disabled={options.disabled}
        errorMessage={options.errorMessage}
        text={testText}
      />
    );
  };
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <AnnotationServicesContext.Provider value={options.services ?? {}}>
        <Host />
      </AnnotationServicesContext.Provider>
    </IntlProvider>,
  );
  return onChange;
}

/** Renders `type.configEditor`; returns the `onChange` spy. */
export function renderEditor<Body, Config>(
  type: AnnotationTypePlugin<Body, Config>,
  initial: Config,
) {
  const onChange = vi.fn<(value: Config) => void>();
  const Editor = type.configEditor;
  if (!Editor) throw new Error(`${type.id} has no config editor`);
  const Host = () => {
    const [value, setValue] = useState(initial);
    return (
      <Editor
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        text={testText}
      />
    );
  };
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <Host />
    </IntlProvider>,
  );
  return onChange;
}
