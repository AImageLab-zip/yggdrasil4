import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messages } from "../i18n/index.ts";
import type { WizardState } from "./parts.tsx";
import { draftContent, notAManifest, TemplateActions } from "./TemplateActions.tsx";

// Review finding I2: a manifest whose text the project encrypts is exported in plaintext only
// after the admin confirms it.

const createObjectURL = vi.fn((_blob: Blob) => "blob:manifest");

beforeEach(() => {
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  createObjectURL.mockClear();
});

function wizard(encryptText: boolean): WizardState {
  return {
    project: { slug: "lab", manifestVersion: 1, epoch: 1 },
    text: '{"name":"Lesion grade"}',
    encryptText,
    readOnly: true,
  } as unknown as WizardState;
}

function show(state: WizardState) {
  render(
    <IntlProvider locale="en" messages={messages}>
      <TemplateActions wizard={state} />
    </IntlProvider>,
  );
}

/** Opens the export menu and picks a format. */
async function exportAs(format: "YAML" | "JSON (exact)") {
  await userEvent.click(screen.getByRole("button", { name: "Download settings file" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: format }));
}

describe("manifest export", () => {
  it("exports at once when the text is not encrypted", async () => {
    show(wizard(false));
    await exportAs("JSON (exact)");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("exports YAML", async () => {
    show(wizard(false));
    await exportAs("YAML");
    const blob = createObjectURL.mock.calls[0]?.[0];
    expect(await blob?.text()).toBe("name: Lesion grade\n");
  });

  it("asks before exporting encrypted text in plaintext (I2)", async () => {
    show(wizard(true));
    await exportAs("JSON (exact)");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("holds them in plaintext");
    expect(createObjectURL).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();

    await exportAs("JSON (exact)");
    await userEvent.click(await screen.findByRole("button", { name: "Export in plaintext" }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]?.[0];
    expect(await blob?.text()).toBe('{"name":"Lesion grade"}');
  });
});

describe("replacing the draft", () => {
  it("asks only when the draft holds modalities or tasks", () => {
    expect(draftContent('{"manifestVersion":1,"modalities":[],"tasks":[]}')).toBeNull();
    expect(draftContent('{"modalities":[{}],"tasks":[{},{}]}')).toEqual({
      modalities: 1,
      tasks: 2,
    });
    // Text that is not JSON was typed by someone.
    expect(draftContent("{ broken")).toEqual({ modalities: 0, tasks: 0 });
  });

  it("names a file with none of a manifest's members", () => {
    expect(notAManifest('{"hello":"world"}')).toBe(true);
    expect(notAManifest("[1, 2]")).toBe(true);
    expect(notAManifest('{"manifestVersion":1}')).toBe(false);
    expect(notAManifest("not json")).toBe(false);
  });
});
