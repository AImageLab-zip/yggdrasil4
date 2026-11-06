import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { classificationTypes } from "@yggdrasil/annotation-classification";
import { referenceTypes } from "@yggdrasil/annotation-references";
import { temporalTypes } from "@yggdrasil/annotation-temporal";
import { valueTypes } from "@yggdrasil/annotation-values";
import { PluginRegistry, schemaCheck } from "@yggdrasil/plugin-api";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { useState } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, test, vi } from "vitest";
import { messages } from "../i18n/index.ts";
import type { Field, FieldContext } from "./check.ts";
import { resolveFields } from "./check.ts";
import { FieldRenderer, type FieldRendererProps } from "./FieldRenderer.tsx";

afterEach(cleanup);

const registry = new PluginRegistry();
for (const type of [...classificationTypes, ...valueTypes, ...referenceTypes, ...temporalTypes]) {
  registry.registerAnnotationType(type);
}

/** The clinical form of the forms-only template: age, smoker, and pack-years for smokers. */
const form: Field[] = [
  {
    id: "age",
    name: "Age",
    type: "ygg.value.number@1",
    config: { unit: "a", minimum: 18, maximum: 120, integer: true },
    required: true,
  },
  { id: "smoker", name: "Smoker", type: "ygg.classification.boolean@1", required: true },
  {
    id: "pack-years",
    name: "Pack-years",
    type: "ygg.value.number@1",
    config: { minimum: 0 },
    showIf: { op: "eq", ref: "smoker", value: true },
  },
];

const encrypted = (id: string) => ({ enc: "AAAA", id, epoch: 1 });
const nameId = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d70";
const optionId = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d71";

type HostProps = Omit<FieldRendererProps, "values" | "onChange" | "registry"> & {
  initial?: Record<string, unknown>;
};

/** Renders the fields with live values; returns a spy on the values after each change. */
function renderFields({ initial = {}, ...props }: HostProps) {
  const changes = vi.fn<(values: Record<string, unknown>) => void>();
  const Host = () => {
    const [values, setValues] = useState(initial);
    return (
      <FieldRenderer
        {...props}
        registry={registry}
        values={values}
        onChange={(id, value) => {
          const { [id]: _, ...rest } = values;
          const next = value === undefined ? rest : { ...values, [id]: value };
          changes(next);
          setValues(next);
        }}
      />
    );
  };
  render(
    <IntlProvider locale="en" defaultLocale="en" messages={messages}>
      <Host />
    </IntlProvider>,
  );
  return changes;
}

describe("show-if", () => {
  test("shows pack-years only for smokers, and it is not required while hidden", async () => {
    const user = userEvent.setup();
    const changes = renderFields({ fields: form });
    expect(screen.queryByRole("textbox", { name: "Pack-years" })).toBeNull();
    // Required fields carry a visible marker and aria-required semantics.
    expect(screen.getByRole("textbox", { name: "Age" }).getAttribute("aria-required")).toBe("true");

    // Keyboard only: Tab past age into the smoker group, then the number key for Yes.
    await user.tab();
    await user.tab();
    await user.keyboard("1");
    expect(changes).toHaveBeenLastCalledWith({ smoker: { value: true } });
    const packYears = screen.getByRole("textbox", { name: "Pack-years" });
    await user.type(packYears, "12.5{Enter}");
    expect(changes).toHaveBeenLastCalledWith({
      smoker: { value: true },
      "pack-years": { value: 12.5 },
    });

    // Answering No hides the field again; its value is kept but no longer checked.
    await user.click(screen.getByRole("radio", { name: "No" }));
    expect(screen.queryByRole("textbox", { name: "Pack-years" })).toBeNull();
    expect(changes).toHaveBeenLastCalledWith({
      smoker: { value: false },
      "pack-years": { value: 12.5 },
    });
    await expectNoAxeViolations();
  });

  test("hidden fields are neither required nor checked; hiding cascades", () => {
    const fields: Field[] = [
      ...form,
      {
        id: "packs-per-day",
        name: "Packs per day",
        type: "ygg.value.number@1",
        required: true,
        showIf: { op: "not", arg: { op: "in", ref: "pack-years", values: [0] } },
      },
    ];
    const verdicts = (values: Record<string, unknown>) =>
      Object.fromEntries(
        resolveFields(fields, values, registry).map((r) => [
          r.field.id,
          [r.visible, r.required, r.problem?.code],
        ]),
      );
    // Not a smoker: pack-years is hidden, so it counts as unanswered and `not in` holds…
    expect(
      verdicts({ age: { value: 40 }, smoker: { value: false }, "pack-years": { value: -1 } }),
    ).toEqual({
      age: [true, true, undefined],
      smoker: [true, true, undefined],
      "pack-years": [false, false, undefined],
      "packs-per-day": [true, true, "required"],
    });
    // …while for a smoker with zero pack-years the dependent field hides.
    expect(verdicts({ smoker: { value: true }, "pack-years": { value: 0 } })).toEqual({
      age: [true, true, "required"],
      smoker: [true, true, undefined],
      "pack-years": [true, false, undefined],
      "packs-per-day": [false, false, undefined],
    });
  });

  test("a task panel's context answers references to tasks at other levels", () => {
    const tasks: Field[] = [
      {
        id: "subtype",
        name: "Subtype",
        type: "ygg.classification.single@1",
        level: "series",
        config: {
          options: [
            { id: "a", name: "A" },
            { id: "b", name: "B" },
          ],
        },
        showIf: { op: "eq", ref: "grade", value: "HGG" },
      },
    ];
    const context = (grade: string | undefined): FieldContext => ({
      items: [{ id: "grade", level: "patient" }, ...tasks],
      path: { patient: "p1", study: "s1", series: "x1" },
      answer: (id, target) =>
        id === "grade" && target.kind === "patient" && target.id === "p1" ? grade : undefined,
    });
    renderFields({ fields: tasks, context: context("HGG") });
    expect(screen.getByRole("radiogroup", { name: "Subtype" })).toBeTruthy();
    cleanup();
    renderFields({ fields: tasks, context: context("LGG") });
    expect(screen.queryByRole("radiogroup", { name: "Subtype" })).toBeNull();
  });
});

describe("validation", () => {
  test("values validate against the body schemas and the types' rules", async () => {
    const fields: Field[] = [
      form[0] as Field,
      {
        id: "diagnosis",
        name: "Diagnosis",
        type: "ygg.classification.single@1",
        config: {
          options: [
            { id: "a", name: "A" },
            { id: "b", name: "B" },
          ],
        },
      },
      {
        id: "symptoms",
        name: "Symptoms",
        type: "ygg.classification.multi@1",
        config: {
          options: [
            { id: "a", name: "A" },
            { id: "b", name: "B" },
          ],
          maxSelected: 1,
        },
      },
    ];
    renderFields({
      fields,
      // A stored age out of bounds, a body its schema rejects, and too many choices.
      initial: { age: { value: 150 }, diagnosis: { choice: 5 }, symptoms: { choices: ["a", "b"] } },
    });
    expect(screen.getByText("Above the maximum.")).toBeTruthy();
    expect(screen.getByText("Invalid value.")).toBeTruthy();
    expect(screen.getByText("Select fewer options.")).toBeTruthy();
    await expectNoAxeViolations();
  });

  test("missing required answers are flagged only when asked", () => {
    renderFields({ fields: form, showMissing: true });
    expect(screen.getAllByText("Required.")).toHaveLength(2);
    cleanup();
    renderFields({ fields: form });
    expect(screen.queryByText("Required.")).toBeNull();
  });

  test("a field whose type or config is unusable says so instead of rendering", () => {
    renderFields({
      fields: [
        { id: "draft", name: "Draft", type: "ygg.classification.single@1", config: {} },
        { id: "box", name: "Lesion", type: "ygg.geometry.box@1" },
        { id: "custom", name: "Custom", type: "org.example.custom@1" },
      ],
    });
    expect(
      screen.getAllByText(/: this field type or its settings are not usable here\.$/),
    ).toHaveLength(3);
  });
});

describe("encrypted names", () => {
  const fields: Field[] = [
    {
      id: "diagnosis",
      name: encrypted(nameId),
      type: "ygg.classification.single@1",
      config: {
        options: [
          { id: "a", name: encrypted(optionId) },
          { id: "b", name: "Benign" },
        ],
      },
    },
  ];

  test("render through the decryption hook", async () => {
    const plain: Record<string, string> = { [nameId]: "Diagnosis", [optionId]: "Malignant" };
    renderFields({ fields, decrypt: (text) => plain[text.id] });
    const group = screen.getByRole("radiogroup", { name: "Diagnosis" });
    expect(within(group).getByRole("radio", { name: "Malignant" })).toBeTruthy();
    await expectNoAxeViolations();
  });

  test("show a placeholder without the hook or before decryption", () => {
    renderFields({ fields, decrypt: () => undefined });
    const group = screen.getByRole("radiogroup", { name: "Encrypted" });
    expect(within(group).getByRole("radio", { name: "Encrypted" })).toBeTruthy();
    cleanup();
    renderFields({ fields });
    expect(screen.getByRole("radiogroup", { name: "Encrypted" })).toBeTruthy();
  });
});

describe("density", () => {
  test("is inherited by default and set when asked", () => {
    const { container } = render(
      <IntlProvider locale="en" defaultLocale="en" messages={messages}>
        <FieldRenderer fields={form} values={{}} onChange={() => {}} registry={registry} />
        <FieldRenderer
          fields={form}
          values={{}}
          onChange={() => {}}
          registry={registry}
          density="comfortable"
        />
      </IntlProvider>,
    );
    const [inherited, comfortable] = [...container.children];
    expect(inherited?.hasAttribute("data-density")).toBe(false);
    expect(comfortable?.getAttribute("data-density")).toBe("comfortable");
  });
});

describe("answers as text", () => {
  const options = [
    { id: "nodule", name: "Nodule" },
    { id: "mass", name: "Mass" },
    { id: "cyst", name: "Cyst" },
  ];
  const labels = [{ id: "dissection", name: "Dissection", color: "#E6194B" }];
  const asset = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d72";
  /** Every built-in type a task panel shows as a field, answered. */
  const fields: Field[] = [
    { id: "single", name: "Finding", type: "ygg.classification.single@1", config: { options } },
    {
      id: "multi",
      name: "Findings",
      type: "ygg.classification.multi@1",
      config: { options },
    },
    { id: "yes-no", name: "Smoker", type: "ygg.classification.boolean@1" },
    {
      id: "ordinal",
      name: "Lung-RADS",
      type: "ygg.classification.ordinal@1",
      config: {
        scale: [
          { id: "2", name: "Benign" },
          { id: "4a", name: "Suspicious" },
        ],
      },
    },
    { id: "number", name: "Diameter", type: "ygg.value.number@1", config: { unit: "mm" } },
    { id: "text", name: "Note", type: "ygg.value.text@1", config: { multiline: true } },
    {
      id: "term",
      name: "Term",
      type: "ygg.ontology.term@1",
      config: {
        multiple: true,
        terms: [
          {
            id: "nodule",
            name: "Lung nodule",
            code: { system: "http://radlex.org", code: "RID50149" },
          },
        ],
      },
    },
    { id: "files", name: "Reports", type: "ygg.attachment.file@1", config: {} },
    { id: "intervals", name: "Phases", type: "ygg.temporal.interval@1", config: { labels } },
  ];
  const values = {
    single: { choice: "mass" },
    multi: { choices: ["nodule", "cyst"] },
    "yes-no": { value: false },
    ordinal: { level: "4a" },
    number: { value: 12.5 },
    text: { text: "Two lines\nof text" },
    term: { terms: ["nodule"] },
    files: { files: [{ asset, name: "report.pdf", mediaType: "application/pdf", size: 2048 }] },
    intervals: {
      intervals: [{ label: "dissection", start: 0, end: 24, startTime: 0, endTime: 0.96 }],
    },
  };
  const answer = (id: string) =>
    document.querySelector(`[data-guide="field-${id}"] [data-guide="field-answer"]`);

  test("each built-in type shows its answer as text, with no control to change it", async () => {
    renderFields({ fields, initial: values, asText: true });
    expect(answer("single")?.textContent).toBe("Mass");
    const chosen = within(answer("multi") as HTMLElement).getAllByRole("listitem");
    expect(chosen.map((item) => item.textContent)).toEqual(["Nodule", "Cyst"]);
    expect(answer("yes-no")?.textContent).toBe("No");
    expect(answer("ordinal")?.textContent).toBe("Suspicious");
    expect(answer("number")?.textContent).toBe("12.5mm");
    expect(answer("text")?.textContent).toBe("Two lines\nof text");
    expect(answer("term")?.textContent).toContain("Lung nodule");
    expect(answer("term")?.textContent).toContain("RadLex RID50149");
    expect(answer("files")?.textContent).toContain("report.pdf");
    // Each name is the term of its answer.
    expect(screen.getByText("Finding").tagName).toBe("DT");
    // No inputs: no radio, checkbox, toggle or text box, and no button to remove a file.
    for (const role of ["radio", "checkbox", "textbox", "combobox"]) {
      expect(screen.queryAllByRole(role)).toEqual([]);
    }
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
    // A type without a display (video intervals) shows its input, disabled: its list.
    expect(answer("intervals")).toBeNull();
    expect(screen.getByText("Dissection")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start an interval here" })).toBeNull();
    await expectNoAxeViolations();
  });

  test("an unanswered field says so, never that it is required", () => {
    renderFields({
      fields: [{ ...(fields[0] as Field), required: true }],
      asText: true,
      showMissing: true,
    });
    expect(answer("single")?.textContent).toBe("No answer");
    expect(screen.queryByText("Required.")).toBeNull();
  });

  test("an answer the type refuses shows its ID and why", () => {
    renderFields({
      fields: [fields[0] as Field],
      initial: { single: { choice: "gone" } },
      asText: true,
    });
    expect(answer("single")?.textContent).toBe("gone");
    expect(screen.getByText("Not one of the options.")).toBeTruthy();
  });
});

describe("the item a control is on (plugin API 1.10.0)", () => {
  test("reaches the host by the field's ID", async () => {
    const parts = new PluginRegistry();
    parts.registerAnnotationType({
      id: "org.example.parts",
      version: "1.0.0",
      name: "Parts",
      body: schemaCheck<Record<string, string>>("urn:example:parts", () => []),
      config: schemaCheck<Record<string, never>>("urn:example:parts-config", () => []),
      levels: ["patient"],
      selector: { required: false },
      aggregation: "none",
      input: ({ onItemFocus }) => (
        <button type="button" onClick={() => onItemFocus?.("tooth-11")}>
          Tooth 11
        </button>
      ),
    });
    const onItemFocus = vi.fn();
    render(
      <IntlProvider locale="en" messages={messages}>
        <FieldRenderer
          fields={[{ id: "chart", name: "Chart", type: "org.example.parts@1" }]}
          values={{}}
          onChange={() => {}}
          onItemFocus={onItemFocus}
          registry={parts}
        />
      </IntlProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Tooth 11" }));
    expect(onItemFocus).toHaveBeenCalledWith("chart", "tooth-11");
  });
});
