import {
  type ConfigEditorProps,
  type DisplayProps,
  type InputProps,
  type StoredFile,
  useAnnotationServices,
} from "@yggdrasil/plugin-api";
import type { AttachedFile, AttachmentFileBody, AttachmentFileConfig } from "@yggdrasil/specs";
import { Button, IconButton, NumberField, TextField } from "@yggdrasil/ui";
import { Download, FileText, Paperclip, Trash2 } from "lucide-react";
import { useState } from "react";
import { FileTrigger } from "react-aria-components";
import { defineMessage, defineMessages, type IntlShape, useIntl } from "react-intl";
import { mediaTypeAccepted, mediaTypeOf, sizeParts } from "./files.ts";

/** The default of `maxFiles`. */
export const MAX_FILES = 20;

const messages = defineMessages({
  attach: { id: "attachment.attach", defaultMessage: "Attach files" },
  none: { id: "attachment.none", defaultMessage: "No files attached." },
  uploading: { id: "attachment.uploading", defaultMessage: "Encrypting and uploading…" },
  unavailable: {
    id: "attachment.unavailable",
    defaultMessage: "Files are attached in the task panel.",
  },
  notAccepted: {
    id: "attachment.notAccepted",
    defaultMessage: "This task does not take files of this type.",
  },
  tooMany: { id: "attachment.tooMany", defaultMessage: "This task takes no more files." },
  mediaTypes: { id: "attachment.mediaTypes", defaultMessage: "Accepted media types" },
  mediaTypesHelp: {
    id: "attachment.mediaTypesHelp",
    defaultMessage:
      "Separated by commas, for example application/pdf, image/*. Empty takes any file.",
  },
  maxFiles: { id: "attachment.maxFiles", defaultMessage: "Files per reader and target" },
  stored: {
    id: "attachment.stored",
    defaultMessage: "Files are encrypted on this device and never opened by the platform.",
  },
});

const fileMessages = {
  failed: defineMessage<{ name: string; code: string }>({
    id: "attachment.failed",
    defaultMessage: "{name} was not attached ({code}).",
  }),
  downloadFailed: defineMessage<{ name: string; code: string }>({
    id: "attachment.downloadFailed",
    defaultMessage: "{name} could not be downloaded ({code}).",
  }),
  download: defineMessage<{ name: string }>({
    id: "attachment.download",
    defaultMessage: "Download {name}",
  }),
  remove: defineMessage<{ name: string }>({
    id: "attachment.remove",
    defaultMessage: "Remove {name}",
  }),
  details: defineMessage<{ size: string; type: string }>({
    id: "attachment.details",
    defaultMessage: "{size} · {type}",
  }),
};

/** A byte count for people, in the reader's locale. */
export function sizeText(intl: IntlShape, bytes: number): string {
  const { value, unit } = sizeParts(bytes);
  return intl.formatNumber(value, {
    style: "unit",
    unit,
    unitDisplay: "short",
    maximumFractionDigits: unit === "byte" || value >= 10 ? 0 : 1,
  });
}

const codeOf = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "error";

/** An attached file: its name, size and media type, and its download and remove buttons. */
function FileRow({
  file,
  onDownload,
  onRemove,
  removeDisabled = false,
}: {
  file: AttachedFile;
  onDownload?: (() => void) | undefined;
  onRemove?: () => void;
  removeDisabled?: boolean;
}) {
  const intl = useIntl();
  return (
    <li
      className="flex items-center gap-2 rounded-control border border-line p-1.5 text-sm"
      data-guide="attachment-file"
    >
      <FileText aria-hidden className="size-4 shrink-0 text-fg-muted" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{file.name}</span>
        <span className="truncate text-xs text-fg-muted">
          {intl.formatMessage(fileMessages.details, {
            size: sizeText(intl, file.size),
            type: file.mediaType,
          })}
        </span>
      </span>
      <span className="ms-auto flex shrink-0 items-center">
        {onDownload && (
          <IconButton
            icon={Download}
            label={intl.formatMessage(fileMessages.download, { name: file.name })}
            onPress={onDownload}
          />
        )}
        {onRemove && (
          <IconButton
            icon={Trash2}
            label={intl.formatMessage(fileMessages.remove, { name: file.name })}
            isDisabled={removeDisabled}
            onPress={onRemove}
          />
        )}
      </span>
    </li>
  );
}

/** The download of an attached file, and why it failed. */
function useDownload() {
  const intl = useIntl();
  const services = useAnnotationServices();
  const [problems, setProblems] = useState<string[]>([]);
  const download = services.download
    ? async (file: AttachedFile) => {
        try {
          await services.download?.(file);
        } catch (error) {
          setProblems([
            intl.formatMessage(fileMessages.downloadFailed, {
              name: file.name,
              code: codeOf(error),
            }),
          ]);
        }
      }
    : undefined;
  return { download, problems, setProblems };
}

/** The attached files as a list, each with its download button. */
export function AttachmentDisplay({
  value,
}: DisplayProps<AttachmentFileBody, AttachmentFileConfig>) {
  const { download, problems } = useDownload();
  return (
    <div className="flex flex-col gap-1.5" data-guide="attachment-files">
      <ul className="flex flex-col gap-1.5">
        {value.files.map((file) => (
          <FileRow
            key={file.asset}
            file={file}
            onDownload={download && (() => void download(file))}
          />
        ))}
      </ul>
      {problems.map((problem) => (
        <p key={problem} className="text-xs text-error-fg" role="alert">
          {problem}
        </p>
      ))}
    </div>
  );
}

/**
 * Attachment (spec §6): the files attached to the target, each with its size and media type, a
 * download button and a remove button, and a file picker. A picked file is encrypted on this
 * device and stored as a derived asset by the host (`attach`) before the body names it; the
 * platform never parses it.
 */
export function AttachmentInput({
  config,
  value,
  onChange,
  label,
  required,
  disabled,
  errorMessage,
}: InputProps<AttachmentFileBody, AttachmentFileConfig>) {
  const intl = useIntl();
  const services = useAnnotationServices();
  const files = value?.files ?? [];
  const [busy, setBusy] = useState(false);
  const { download, problems, setProblems } = useDownload();
  const max = config.maxFiles ?? MAX_FILES;
  const set = (next: readonly AttachedFile[]) => {
    const [first, ...rest] = next;
    onChange(first === undefined ? undefined : { files: [first, ...rest] });
  };
  const attach = async (picked: readonly File[]) => {
    const { attach: store } = services;
    if (!store) return;
    setBusy(true);
    const errors: string[] = [];
    let next = [...files];
    for (const file of picked) {
      if (next.length >= max) {
        errors.push(intl.formatMessage(messages.tooMany));
        break;
      }
      if (!mediaTypeAccepted(mediaTypeOf(file), config.mediaTypes)) {
        errors.push(
          intl.formatMessage(fileMessages.failed, {
            name: file.name,
            code: intl.formatMessage(messages.notAccepted),
          }),
        );
        continue;
      }
      try {
        const stored: StoredFile = await store(file);
        next = [...next, stored];
        set(next);
      } catch (error) {
        errors.push(
          intl.formatMessage(fileMessages.failed, { name: file.name, code: codeOf(error) }),
        );
      }
    }
    setProblems(errors);
    setBusy(false);
  };

  return (
    <fieldset
      className="flex min-w-0 flex-col gap-2"
      aria-invalid={errorMessage !== undefined || undefined}
      data-guide="attachment-files"
    >
      <legend className="mb-1 text-xs font-medium text-fg">
        {label}
        {required && <span aria-hidden> *</span>}
      </legend>
      {files.length === 0 ? (
        <p className="text-sm text-fg-muted">{intl.formatMessage(messages.none)}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {files.map((file) => (
            <FileRow
              key={file.asset}
              file={file}
              onDownload={download && (() => void download(file))}
              onRemove={() => set(files.filter((other) => other.asset !== file.asset))}
              removeDisabled={disabled || busy}
            />
          ))}
        </ul>
      )}
      {errorMessage && (
        <p className="text-xs text-error-fg" role="alert">
          {errorMessage}
        </p>
      )}
      {problems.map((problem) => (
        <p key={problem} className="text-xs text-error-fg" role="alert">
          {problem}
        </p>
      ))}
      {services.attach === undefined ? (
        <p className="text-xs text-fg-muted">{intl.formatMessage(messages.unavailable)}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <FileTrigger
            allowsMultiple
            acceptedFileTypes={config.mediaTypes}
            onSelect={(list) => list && void attach([...list])}
          >
            <Button
              isDisabled={disabled || busy || files.length >= max}
              data-guide="attachment-attach"
            >
              <Paperclip aria-hidden />
              {intl.formatMessage(messages.attach)}
            </Button>
          </FileTrigger>
          {busy && (
            <span role="status" className="text-xs text-fg-muted">
              {intl.formatMessage(messages.uploading)}
            </span>
          )}
          <span className="text-xs text-fg-muted">{intl.formatMessage(messages.stored)}</span>
        </div>
      )}
    </fieldset>
  );
}

/** The attachment task's editor: the media types it takes and how many files a reader attaches. */
export function AttachmentEditor({ value, onChange }: ConfigEditorProps<AttachmentFileConfig>) {
  const intl = useIntl();
  const [typesText, setTypesText] = useState((value.mediaTypes ?? []).join(", "));
  const setTypes = (input: string) => {
    setTypesText(input);
    const types = [
      ...new Set(
        input
          .split(",")
          .map((part) => part.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    const { mediaTypes: _, ...rest } = value;
    const [first, ...others] = types;
    onChange(first === undefined ? rest : { ...rest, mediaTypes: [first, ...others] });
  };
  return (
    <div className="flex flex-col gap-3" data-guide="attachment-editor">
      <TextField
        label={intl.formatMessage(messages.mediaTypes)}
        description={intl.formatMessage(messages.mediaTypesHelp)}
        value={typesText}
        onChange={setTypes}
        mono
      />
      <NumberField
        label={intl.formatMessage(messages.maxFiles)}
        value={value.maxFiles ?? MAX_FILES}
        onChange={(n) => {
          const { maxFiles: _, ...rest } = value;
          onChange(Number.isNaN(n) || n === MAX_FILES ? rest : { ...rest, maxFiles: n });
        }}
        minValue={1}
        maxValue={100}
        step={1}
        className="w-48"
      />
    </div>
  );
}
