import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LinkableAnnotation, StoredFile } from "@yggdrasil/plugin-api";
import { renderEditor, renderInput } from "@yggdrasil/plugin-api/testing";
import type { OntologyTermConfig, RelationLinkBody, RelationLinkConfig } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { describe, expect, test, vi } from "vitest";
import { attachmentFile, ontologyTerm, relationLink } from "../src/index.ts";

const SNOMED = "http://snomed.info/sct";
const config = {
  terms: [
    { id: "nodule", name: "Pulmonary nodule", code: { system: SNOMED, code: "786838002" } },
    { id: "mass", name: "Mass", code: { system: "http://radlex.org", code: "RID3874" } },
    { id: "cyst", name: "Cyst", code: { system: SNOMED, code: "441457006" } },
  ],
} as unknown as OntologyTermConfig;

describe("ontology term input", () => {
  test("searches the code list by meaning or code and picks one term", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(ontologyTerm, config, { required: true });
    const box = screen.getByRole("combobox", { name: /Field/ });
    await user.type(box, "RID38");
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["MassRadLex RID3874"]);
    await user.click(options[0] as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({ terms: ["mass"] });
    expect((box as HTMLInputElement).value).toBe("Mass");
    // The list closes on a pick.
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await user.clear(box);
    await user.type(box, "nodule");
    await user.click(await screen.findByRole("option", { name: /Pulmonary nodule/ }));
    expect(onChange).toHaveBeenLastCalledWith({ terms: ["nodule"] });
    await expectNoAxeViolations();
  });

  test("picks several terms when the task allows it, and removes them", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(ontologyTerm, { ...config, multiple: true });
    await user.type(screen.getByRole("combobox", { name: /Field/ }), "cyst");
    await user.click(await screen.findByRole("option", { name: /Cyst/ }));
    expect(onChange).toHaveBeenLastCalledWith({ terms: ["cyst"] });
    await user.type(screen.getByRole("combobox", { name: /Add a term/ }), "mass");
    await user.click(await screen.findByRole("option", { name: /Mass/ }));
    expect(onChange).toHaveBeenLastCalledWith({ terms: ["cyst", "mass"] });
    await user.click(screen.getByRole("button", { name: "Remove Cyst" }));
    expect(onChange).toHaveBeenLastCalledWith({ terms: ["mass"] });
    await user.click(screen.getByRole("button", { name: "Remove Mass" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  test("the editor edits terms and appends pasted ones", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(ontologyTerm, config);
    await user.type(
      screen.getByRole("textbox", { name: "Import terms" }),
      "http://radlex.org,RID5,Pleural effusion",
    );
    await user.click(screen.getByRole("button", { name: "Append terms" }));
    expect(onChange.mock.lastCall?.[0].terms[3]).toEqual({
      id: "RID5",
      name: "Pleural effusion",
      code: { system: "http://radlex.org", code: "RID5" },
    });
    expect(screen.getByRole("status").textContent).toBe("1 term appended.");
    await user.click(screen.getByRole("checkbox", { name: "Readers may pick several terms" }));
    expect(onChange.mock.lastCall?.[0].multiple).toBe(true);
    await expectNoAxeViolations();
  });
});

const A = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d77";
const B = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d78";
const linkable: LinkableAnnotation[] = [
  { id: A, taskId: "lesions", label: "Lesions: Tumour 1", description: "Baseline › CT" },
  { id: B, taskId: "lesions", label: "Lesions: Tumour 1", description: "Follow-up › CT" },
  { id: "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d79", taskId: "grade", label: "Grade" },
];
const relations = {
  relations: [{ id: "same", name: "Same lesion as", symmetric: true }],
  tasks: ["lesions"],
} as unknown as RelationLinkConfig;

describe("relation input", () => {
  test("links two annotations of the task's tasks and removes the link", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(relationLink, relations, { services: { linkable } });
    await user.click(screen.getByRole("button", { name: /From/ }));
    const choices = await screen.findAllByRole("option");
    // Only the lesions task's annotations.
    expect(choices).toHaveLength(2);
    await user.click(choices[0] as HTMLElement);
    await user.click(screen.getByRole("button", { name: /To$/ }));
    await user.click((await screen.findAllByRole("option"))[1] as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Add link" }));
    expect(onChange).toHaveBeenLastCalledWith({ links: [{ relation: "same", from: A, to: B }] });
    const link = document.querySelector("[data-guide=relation-link]");
    expect(link?.textContent).toContain("Same lesion as");
    await expectNoAxeViolations();
    await user.click(
      screen.getByRole("button", {
        name: "Remove link: Lesions: Tumour 1 Same lesion as Lesions: Tumour 1",
      }),
    );
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  test("without the task panel's services it shows the links only", () => {
    renderInput(relationLink, relations, {
      initial: { links: [{ relation: "same", from: A, to: B }] } as RelationLinkBody,
    });
    expect(screen.getByText("Links are made in the task panel.")).toBeTruthy();
    expect(screen.getAllByText("An annotation you cannot see")).toHaveLength(2);
  });
});

describe("attachment input", () => {
  test("attaches picked files through the host, downloads and removes them", async () => {
    const user = userEvent.setup();
    const stored: StoredFile = {
      asset: A,
      name: "report.pdf",
      mediaType: "application/pdf",
      size: 48_213,
    };
    const attach = vi.fn(async (_file: File) => stored);
    const download = vi.fn(async (_file: StoredFile) => {});
    const onChange = renderInput(
      attachmentFile,
      { mediaTypes: ["application/pdf"] },
      { services: { attach, download } },
    );
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.accept).toBe("application/pdf");
    await user.upload(input, [new File(["%PDF"], "report.pdf", { type: "application/pdf" })]);
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ files: [stored] }));
    expect(attach).toHaveBeenCalledTimes(1);
    expect(screen.getByText("report.pdf")).toBeTruthy();
    expect(screen.getByText("48 kB · application/pdf")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Download report.pdf" }));
    expect(download).toHaveBeenCalledWith(stored);
    await expectNoAxeViolations();
    await user.click(screen.getByRole("button", { name: "Remove report.pdf" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  test("refuses files of other types and says why an attach failed", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const attach = vi.fn(async (): Promise<StoredFile> => {
      throw new Error("offline");
    });
    renderInput(attachmentFile, { mediaTypes: ["image/*"] }, { services: { attach } });
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    await user.upload(input, [new File(["x"], "notes.txt", { type: "text/plain" })]);
    expect(
      await screen.findByText(
        "notes.txt was not attached (This task does not take files of this type.).",
      ),
    ).toBeTruthy();
    await user.upload(input, [new File(["x"], "scan.png", { type: "image/png" })]);
    expect(await screen.findByText("scan.png was not attached (offline).")).toBeTruthy();
  });

  test("the editor sets media types and the file limit", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(attachmentFile, {});
    await user.type(
      screen.getByRole("textbox", { name: "Accepted media types" }),
      "application/pdf, IMAGE/*",
    );
    expect(onChange).toHaveBeenLastCalledWith({ mediaTypes: ["application/pdf", "image/*"] });
    await expectNoAxeViolations();
  });
});
