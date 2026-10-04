/**
 * Templates (spec §11): start the draft from a starter template, import a manifest JSON file
 * (refused unless it is a schema-valid manifest), or export the draft as a reusable template.
 * Import and export keep the exact text, so a manifest round-trips byte for byte.
 *
 * The manifest is not patient data and is plaintext by design (spec §4), so exporting it through
 * a Blob URL is allowed (architecture §4.7 forbids that for plaintext patient data).
 */
import { Button, Menu, MenuItem, MenuTrigger } from "@yggdrasil/ui";
import { Download, FileUp, LayoutTemplate } from "lucide-react";
import { useState } from "react";
import { FileTrigger } from "react-aria-components";
import { defineMessages, FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { toasts } from "../toasts.ts";
import { checkManifest, type DraftProblem } from "./manifest.ts";
import { ProblemList } from "./ProblemList.tsx";
import type { WizardState } from "./parts.tsx";
import { STARTER_TEMPLATES } from "./templates.ts";

const messages = defineMessages({
  start: { id: "wizard.templates.start", defaultMessage: "Start from a template" },
  import: { id: "wizard.templates.import", defaultMessage: "Import manifest" },
  export: { id: "wizard.templates.export", defaultMessage: "Export template" },
  imported: { id: "wizard.templates.imported", defaultMessage: "Manifest imported into the draft" },
  refused: {
    id: "wizard.templates.refused",
    defaultMessage: "Not imported: the file is not a valid manifest.",
  },
  unreadable: {
    id: "wizard.templates.unreadable",
    defaultMessage: "Not imported: the file could not be read as UTF-8 text.",
  },
});

const templateNames: Readonly<Record<string, MessageDescriptor>> = defineMessages({
  "brain-tumour-mri": {
    id: "wizard.templates.brainTumourMri",
    defaultMessage: "Brain tumour MRI segmentation",
  },
  "dental-cbct": { id: "wizard.templates.dentalCbct", defaultMessage: "Dental CBCT" },
  "dermatology-photo": {
    id: "wizard.templates.dermatologyPhoto",
    defaultMessage: "Dermatology photo classification",
  },
  "forms-only": { id: "wizard.templates.formsOnly", defaultMessage: "Clinical forms only" },
});

/** Saves `text` as a file the user downloads. */
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function TemplateActions({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const [refused, setRefused] = useState<DraftProblem[] | "unreadable" | null>(null);
  const { project } = wizard;
  const context = { latestVersion: project.manifestVersion ?? 0, epoch: project.epoch };

  const use = (text: string) => {
    const problems = checkManifest(text, context);
    if (problems.some((problem) => problem.source !== "rule")) {
      setRefused(problems);
      return;
    }
    setRefused(null);
    wizard.setText(text);
    toasts.add({ title: intl.formatMessage(messages.imported), tone: "ok" }, { timeout: 3000 });
  };

  const importFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      use(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      setRefused("unreadable");
    }
  };

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap justify-end gap-2">
        {!wizard.published && (
          <>
            <MenuTrigger>
              <Button data-guide="wizard-start-template">
                <LayoutTemplate aria-hidden />
                <FormattedMessage {...messages.start} />
              </Button>
              <Menu
                placement="bottom end"
                onAction={(key) => {
                  const template = STARTER_TEMPLATES.find((t) => t.id === key);
                  if (template) use(template.text);
                }}
              >
                {STARTER_TEMPLATES.map((template) => {
                  const name = templateNames[template.id];
                  return (
                    <MenuItem key={template.id} id={template.id}>
                      {name ? intl.formatMessage(name) : template.id}
                    </MenuItem>
                  );
                })}
              </Menu>
            </MenuTrigger>
            <FileTrigger acceptedFileTypes={["application/json", ".json"]} onSelect={importFile}>
              <Button data-guide="wizard-import">
                <FileUp aria-hidden />
                <FormattedMessage {...messages.import} />
              </Button>
            </FileTrigger>
          </>
        )}
        <Button
          data-guide="wizard-export"
          onPress={() => download(`${project.slug}.manifest.json`, wizard.text)}
        >
          <Download aria-hidden />
          <FormattedMessage {...messages.export} />
        </Button>
      </div>
      {refused && (
        <div className="flex max-w-xl flex-col gap-1" role="alert">
          <p className="text-sm text-error-fg">
            <FormattedMessage
              {...(refused === "unreadable" ? messages.unreadable : messages.refused)}
            />
          </p>
          {refused !== "unreadable" && <ProblemList problems={refused.slice(0, 20)} />}
        </div>
      )}
    </div>
  );
}
