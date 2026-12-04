import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderEditor, renderInput } from "@yggdrasil/plugin-api/testing";
import type { GeometryPointConfig } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { describe, expect, test } from "vitest";
import { box, point, polygon } from "../src/index.ts";

const labels = [
  { id: "left", name: "Left", color: "#E5484D" },
  {
    id: "right",
    name: { enc: "AAAA", id: "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d77", epoch: 1 },
    color: "#FFB224",
    code: { system: "http://snomed.info/sct", code: "123", display: "Right" },
  },
] as const;

describe("labels needed for done on shape tasks (specs 1.67.0)", () => {
  test("needs every label by default; none needed writes an empty list", async () => {
    const user = userEvent.setup();
    const teeth = [
      { id: "11", name: "Tooth 11", color: "#E5484D" },
      { id: "12", name: "Tooth 12", color: "#FFB224" },
    ] as const;
    const onChange = renderEditor(polygon, { labels: [...teeth] });
    const needed = () => screen.getAllByRole("checkbox", { name: "Needed for done" });
    expect(needed().map((b) => (b as HTMLInputElement).checked)).toEqual([true, true]);
    expect(screen.getByText(/done with any shape/)).toBeTruthy();
    await user.click(needed()[0] as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({ labels: teeth, requiredLabels: ["12"] });
    await user.click(needed()[1] as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({ labels: teeth, requiredLabels: [] });
    for (const box of needed()) await user.click(box);
    expect(onChange.mock.lastCall?.[0]).not.toHaveProperty("requiredLabels");
  });
});

describe("labels editor", () => {
  test("edits names, colours and codes; new labels take the next palette colour", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(point, { labels: [...labels] });
    const names = screen.getAllByRole("textbox", { name: "Name" });
    expect(names.map((n) => (n as HTMLInputElement).value)).toEqual(["Left", "Encrypted name"]);

    // The first unused palette colour is the second one.
    await user.click(screen.getByRole("button", { name: "Add label" }));
    expect(onChange).toHaveBeenLastCalledWith({
      labels: [...labels, { id: "label-3", name: "", color: "#0091FF" }],
    });

    // A colour is overridable, stored in uppercase, and flagged until it is complete.
    const color = screen.getAllByRole("textbox", { name: "Colour" })[0] as HTMLElement;
    await user.clear(color);
    await user.type(color, "#12a5");
    expect(screen.getByText("A colour such as #E5484D.")).toBeTruthy();
    await user.type(color, "94");
    expect(screen.queryByText("A colour such as #E5484D.")).toBeNull();
    expect(onChange.mock.lastCall?.[0].labels[0]).toEqual({
      id: "left",
      name: "Left",
      color: "#12A594",
    });

    // A code is optional: clearing both parts removes it; its display is kept while it exists.
    const [system, code] = [
      screen.getAllByRole("textbox", { name: "Code system" })[0] as HTMLElement,
      screen.getAllByRole("textbox", { name: "Code" })[0] as HTMLElement,
    ];
    await user.type(system, "radlex");
    await user.type(code, "RID1");
    expect(onChange.mock.lastCall?.[0].labels[0].code).toEqual({ system: "radlex", code: "RID1" });
    await user.clear(system);
    await user.clear(code);
    expect(onChange.mock.lastCall?.[0].labels[0]).not.toHaveProperty("code");
    await user.clear(screen.getAllByRole("textbox", { name: "Code" })[1] as HTMLElement);
    expect(onChange.mock.lastCall?.[0].labels[1]?.code).toEqual({
      system: "http://snomed.info/sct",
      code: "",
      display: "Right",
    });

    // The display is edited too; an empty one is left out.
    const display = screen.getAllByRole("textbox", { name: "Code display" })[1] as HTMLElement;
    expect((display as HTMLInputElement).value).toBe("Right");
    await user.type(display, " lung");
    expect(onChange.mock.lastCall?.[0].labels[1]?.code?.display).toBe("Right lung");
    await user.clear(display);
    expect(onChange.mock.lastCall?.[0].labels[1]?.code).toEqual({
      system: "http://snomed.info/sct",
      code: "",
    });

    // IDs are checked at the row; at least one label stays.
    const ids = screen.getAllByRole("textbox", { name: "ID" });
    await user.clear(ids[2] as HTMLElement);
    await user.type(ids[2] as HTMLElement, "left");
    expect(screen.getByText("This ID is already used.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove Encrypted name" }));
    await user.click(screen.getByRole("button", { name: "Remove Left" }));
    expect(screen.getByRole("button", { name: /^Remove/ })).toHaveProperty("disabled", true);
    await expectNoAxeViolations();
  });
});

describe("label input", () => {
  test("shows and changes a shape's label, with each label's colour", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(
      polygon,
      { labels: [labels[0], { id: "skin", name: "Skin", color: "#8E4EC6" }] },
      { initial: { label: "left" } },
    );
    expect(screen.getByRole("radio", { name: "Left" })).toHaveProperty("checked", true);
    await user.click(screen.getByRole("radio", { name: "Skin" }));
    expect(onChange).toHaveBeenLastCalledWith({ label: "skin" });
    await expectNoAxeViolations();
  });
});

test("each geometry type draws one labelled shape of its geometry", () => {
  expect([point, box, polygon].map((type) => type.shape?.geometry)).toEqual([
    "Point",
    "Box",
    "Polygon",
  ]);
  const config: GeometryPointConfig = { labels: [labels[0], labels[1]] };
  expect(point.shape?.labels(config)).toEqual([
    { id: "left", name: "Left", color: "#E5484D" },
    { id: "right", name: labels[1].name, color: "#FFB224" },
  ]);
  const body = box.shape?.body("right");
  expect(body).toEqual({ label: "right" });
  expect(body && box.shape?.label(body)).toBe("right");
});
