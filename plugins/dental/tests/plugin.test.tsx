import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { contributionProblems, PluginRegistry, validatePayload } from "@yggdrasil/plugin-api";
import { definePlugin } from "@yggdrasil/plugin-api/author";
import { renderEditor, renderInput, testText } from "@yggdrasil/plugin-api/testing";
import { IntlProvider } from "react-intl";
import { describe, expect, test } from "vitest";
import manifest from "../src/manifest.json" with { type: "json" };
import { EN, IT } from "../src/messages.ts";
import { GUIDE_FIGURE } from "../src/odontogram/components.tsx";
import { DEFAULT_CONFIG, type OdontogramBody, statusItem } from "../src/odontogram/model.ts";
import { contribution, host, marker, modality, odontogram } from "./host.ts";

describe("the dental plugin", () => {
  test("provides what its manifest declares and passes the registry's checks", () => {
    expect(contributionProblems(manifest.id, manifest.provides, contribution)).toEqual([]);
    const registry = new PluginRegistry()
      .registerAnnotationType(odontogram)
      .registerAnnotationType(marker)
      .registerModality(modality);
    expect(registry.annotationType("it.unimore.aimagelab.dental.odontogram@1")).toBe(odontogram);
    expect(registry.modality("it.unimore.aimagelab.dental.photo-set@1")).toBe(modality);
  });

  test("lies outside the reserved namespace", () => {
    expect(manifest.id.startsWith("ygg.")).toBe(false);
  });
});

describe("the odontogram's control", () => {
  test("a reader picks a tooth, then its status", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(odontogram, DEFAULT_CONFIG, { required: true });
    // Both arches, each in two quadrants.
    expect(screen.getAllByRole("radio")).toHaveLength(32);
    await user.click(screen.getByRole("radio", { name: "Tooth 36" }));
    const statuses = screen.getByRole("radiogroup", { name: "Status of tooth 36" });
    await user.click(within(statuses).getByRole("radio", { name: "Implant" }));
    expect(onChange).toHaveBeenLastCalledWith({ teeth: { "36": "implant" } });
    expect(screen.getByRole("radio", { name: "Tooth 36: Implant" })).toBeTruthy();
    await user.click(within(statuses).getByRole("radio", { name: "Not charted" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  test("on a tooth, digits set its status and 0 clears it", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(odontogram, DEFAULT_CONFIG);
    await user.click(screen.getByRole("radio", { name: "Tooth 18" }));
    await user.keyboard("2");
    expect(onChange).toHaveBeenLastCalledWith({ teeth: { "18": "missing" } });
    await user.keyboard("0");
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  test("marks the uncharted teeth present in one go", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(odontogram, DEFAULT_CONFIG, {
      initial: { teeth: { "18": "missing" } },
    });
    await user.click(screen.getByRole("button", { name: "Mark the uncharted teeth: Present" }));
    const last = onChange.mock.lastCall?.[0];
    expect(Object.keys(last?.teeth ?? {})).toHaveLength(32);
    expect(last?.teeth["18"]).toBe("missing");
  });

  test("a deciduous tooth is never offered an implant", async () => {
    const user = userEvent.setup();
    renderInput(odontogram, { ...DEFAULT_CONFIG, dentition: "deciduous" as const });
    expect(screen.getAllByRole("radio")).toHaveLength(20);
    await user.click(screen.getByRole("radio", { name: "Tooth 55" }));
    const statuses = screen.getByRole("radiogroup", { name: "Status of tooth 55" });
    expect(within(statuses).queryByRole("radio", { name: "Implant" })).toBeNull();
    expect(within(statuses).getByRole("radio", { name: "Retained deciduous" })).toBeTruthy();
  });

  test("speaks Italian when the app does, with the catalogs the app merged", async () => {
    // The app merges the package's catalogs (messages.it.json over messages.en.json) into its own.
    renderInput(odontogram, DEFAULT_CONFIG, {
      initial: { teeth: { "11": "crown" } },
      intl: { locale: "it", messages: { ...EN, ...IT } },
    });
    expect(screen.getByRole("radio", { name: "Dente 11: Corona" })).toBeTruthy();
    expect(screen.getByText("Superiore destro")).toBeTruthy();
  });

  test("tells the host which tooth the reader chose, for the panel's digits", async () => {
    const user = userEvent.setup();
    const focused: (string | undefined)[] = [];
    renderInput(odontogram, DEFAULT_CONFIG, { onItemFocus: (item) => focused.push(item) });
    await user.click(screen.getByRole("radio", { name: "Tooth 36" }));
    expect(focused).toEqual(["36"]);
    // Choosing it again lets it go.
    await user.click(screen.getByRole("radio", { name: "Tooth 36" }));
    expect(focused).toEqual(["36", undefined]);
  });

  test("its guide shows the package's figure when the host gives one", () => {
    const factory = definePlugin(() => ({}));
    const url = (name: string) =>
      name === GUIDE_FIGURE ? `/v1/plugins/e/files/${name}` : undefined;
    factory({ ...host, files: { images: [GUIDE_FIGURE], url } });
    try {
      renderInput(odontogram, DEFAULT_CONFIG);
      const figure = screen.getByRole("img", {
        name: /FDI chart: quadrants 1 and 2 above/,
      }) as HTMLImageElement;
      expect(figure.tagName).toBe("IMG");
      expect(figure.getAttribute("src")).toBe("/v1/plugins/e/files/fdi-chart.svg");
    } finally {
      factory(host);
    }
  });

  test("the answer, read only", () => {
    const Display = odontogram.display;
    if (!Display) throw new Error("no display");
    const value: OdontogramBody = { teeth: { "18": "missing", "28": "missing", "36": "implant" } };
    render(
      <IntlProvider locale="en" defaultLocale="en">
        <Display config={DEFAULT_CONFIG} value={value} label="Chart" text={testText} />
      </IntlProvider>,
    );
    expect(screen.getByText("Missing: 18, 28")).toBeTruthy();
    expect(screen.getByText("Implant: 36")).toBeTruthy();
  });
});

describe("the wizard's editors", () => {
  test("the odontogram's dentition and statuses", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(odontogram, DEFAULT_CONFIG);
    await user.click(screen.getByRole("radio", { name: "Mixed (both)" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_CONFIG, dentition: "mixed" });
    await user.click(screen.getByRole("checkbox", { name: "Impacted" }));
    expect(
      onChange.mock.lastCall?.[0].statuses.map((status: { id: string }) => status.id),
    ).not.toContain("impacted");
  });

  test("an unchecked status keeps nothing; one kept keeps its guideline", async () => {
    const user = userEvent.setup();
    const config = {
      dentition: "permanent" as const,
      statuses: [{ ...statusItem("missing"), guideline: "Extracted or agenetic" }],
    };
    const onChange = renderEditor(odontogram, config);
    await user.click(screen.getByRole("checkbox", { name: "Present" }));
    expect(onChange).toHaveBeenLastCalledWith({
      dentition: "permanent",
      statuses: [
        statusItem("present"),
        { ...statusItem("missing"), guideline: "Extracted or agenetic" },
      ],
    });
  });

  test("the tooth marker's dentition", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(marker, { dentition: "permanent" as const });
    await user.click(screen.getByRole("radio", { name: "Deciduous (51–85)" }));
    expect(onChange).toHaveBeenLastCalledWith({ dentition: "deciduous" });
  });
});

describe("the tooth marker", () => {
  test("its labels are the dentition's teeth; a point's tooth is checked", () => {
    const labels = marker.shape?.labels({ dentition: "deciduous" }) ?? [];
    expect(labels).toHaveLength(20);
    // In chart order, from the patient's upper right.
    expect(labels[0]).toEqual({ id: "55", name: "55", color: "#f76808" });
    expect(marker.shape?.body("16")).toEqual({ label: "16" });
    const point = { space: "pixel", geometry: { type: "Point", coordinates: [10, 20] } };
    const payload = (label: string) => ({ body: { label }, selector: point });
    const config = { dentition: "permanent" } as const;
    expect(validatePayload(marker, payload("16"), config).ok).toBe(true);
    expect(validatePayload(marker, { body: { label: "16" } }, config).ok).toBe(false);
    expect(validatePayload(marker, payload("19"), config).ok).toBe(false);
    expect(marker.validate?.({ label: "55" }, { dentition: "permanent" })).toEqual([
      { pointer: "/label", code: "tooth-not-in-dentition" },
    ]);
    expect(marker.extent?.of?.({ label: "16" }, { dentition: "permanent" })).toEqual([
      { label: "16", value: 1, unit: "1" },
    ]);
    expect(marker.compare?.measure).toBe("distance");
  });

  test("the reader changes which tooth a point marks", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(
      marker,
      { dentition: "permanent" as const },
      { initial: { label: "11" } },
    );
    await user.click(screen.getByRole("button", { name: /Tooth 11/ }));
    await user.click(screen.getByRole("option", { name: "Tooth 46" }));
    expect(onChange).toHaveBeenLastCalledWith({ label: "46" });
  });
});
