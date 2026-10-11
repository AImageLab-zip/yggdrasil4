/**
 * An export link's page (spec §14, architecture §18), signed out: a browser following
 * `/x/<token>` is sent here with the token in the fragment (`/download#<token>`), which browsers
 * never send to a server. The page reads the link's JSON index from the API and shows the size,
 * the parts with their SHA-256s, the expiry and the curl command to copy; an expired, revoked or
 * unknown link says so plainly. Downloads go through the part links (`/x/<token>/<n>`), which
 * answer with a redirect to the storage host.
 *
 * A protected link (owner decision on WP-54f) answers nothing without its code: the page asks
 * for it and sends it in the `X-Ygg-Link-Code` header, never in a URL. It keeps the code in
 * memory only; a part's download then asks the API for the part's download URL as JSON (with the
 * header) and navigates to it, since a plain link cannot carry a header.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, Lockup, TextField } from "@yggdrasil/ui";
import { Download } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { formatBytes } from "../admin/format.ts";
import type { Schemas } from "../api/client.ts";
import { CODE_HEADER } from "../export/api.ts";
import { LinkFields } from "../export/LinkFields.tsx";
import { GuideButton, usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { AboutButton } from "../shell/AboutDialog.tsx";
import { DevelopedBy, InstitutionName } from "../shell/Credit.tsx";
import { LegalLinks } from "../shell/LegalLinks.tsx";

type LinkIndex = Schemas["LinkIndex"];

const TOKEN = /^ygx_[A-Za-z0-9_-]{43}$/;

const messages = defineMessages({
  title: { id: "download.title", defaultMessage: "Export download" },
  intro: {
    id: "download.intro",
    defaultMessage:
      "A plain zip archive exported from a Yggdrasil project. Whoever has this link, and its code if it has one, can download it until it expires.",
  },
  loading: { id: "download.loading", defaultMessage: "Reading the link…" },
  unknown: {
    id: "download.unknown",
    defaultMessage: "This link is not known. Check that it was copied whole.",
  },
  revoked: {
    id: "download.revoked",
    defaultMessage: "This link was revoked: the archive's files are deleted.",
  },
  expired: {
    id: "download.expired",
    defaultMessage: "This link expired: the archive's files are deleted.",
  },
  gone: {
    id: "download.gone",
    defaultMessage: "This export did not finish: it has no files.",
  },
  notReady: {
    id: "download.notReady",
    defaultMessage: "This export is not ready yet. Try again later.",
  },
  tooMany: {
    id: "download.tooMany",
    defaultMessage:
      "Too many unknown links or wrong codes from this network, or for this link. Wait a minute and try again.",
  },
  code: {
    id: "download.code",
    defaultMessage: "This link is protected: enter the code you were given with it.",
  },
  codeWrong: {
    id: "download.codeWrong",
    defaultMessage: "Wrong code. Check it and try again.",
  },
  codeLabel: { id: "download.codeLabel", defaultMessage: "Code" },
  codeHelp: {
    id: "download.codeHelp",
    defaultMessage: "20 letters and digits, in groups of five.",
  },
  open: { id: "download.open", defaultMessage: "Open" },
  downloadFailed: {
    id: "download.downloadFailed",
    defaultMessage: "The download could not start. Try again.",
  },
  failed: {
    id: "download.failed",
    defaultMessage: "The link could not be read. Try again later.",
  },
  parts: { id: "download.parts", defaultMessage: "Files" },
  part: { id: "download.part", defaultMessage: "Part" },
  size: { id: "download.size", defaultMessage: "Size" },
  sha256: { id: "download.sha256", defaultMessage: "SHA-256" },
  download: { id: "download.download", defaultMessage: "Download" },
  checksums: {
    id: "download.checksums",
    defaultMessage: "Check a downloaded file with `sha256sum`: it must print the SHA-256 shown.",
  },
});

const summaryMessage = defineMessage<{ size: string; parts: number; date: string }>({
  id: "download.summary",
  defaultMessage:
    "{size} in {parts, plural, one {# part} other {# parts}}, each a complete zip archive. Available until {date}.",
});
const partName = defineMessage<{ number: number }>({
  id: "download.partName",
  defaultMessage: "Part {number}",
});

type Outcome =
  | { readonly kind: "index"; readonly index: LinkIndex }
  | {
      readonly kind:
        | "unknown"
        | "revoked"
        | "expired"
        | "gone"
        | "notReady"
        | "tooMany"
        | "code"
        | "codeWrong"
        | "failed";
    };

function linkRequest(code: string | null): RequestInit {
  return {
    headers: { Accept: "application/json", ...(code && { [CODE_HEADER]: code }) },
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  };
}

async function readLink(token: string, code: string | null): Promise<Outcome> {
  if (!TOKEN.test(token)) return { kind: "unknown" };
  const response = await fetch(`/x/${token}?format=json`, linkRequest(code));
  if (response.ok) return { kind: "index", index: (await response.json()) as LinkIndex };
  let slug = "";
  try {
    const problem = (await response.json()) as { type?: string };
    slug = problem.type?.split(":").at(-1) ?? "";
  } catch {
    // Not a problem document.
  }
  if (response.status === 404) return { kind: "unknown" };
  if (response.status === 429) return { kind: "tooMany" };
  if (slug === "link-code-required") return { kind: "code" };
  if (slug === "link-code-invalid") return { kind: "codeWrong" };
  if (slug === "link-revoked") return { kind: "revoked" };
  if (slug === "link-expired") return { kind: "expired" };
  if (slug === "link-gone") return { kind: "gone" };
  if (slug === "export-not-ready") return { kind: "notReady" };
  return { kind: "failed" };
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-fg">
      <main className="flex flex-1 items-start justify-center px-4 py-[6vh]">
        <div className="flex w-full max-w-3xl flex-col gap-6">
          <div className="flex flex-col gap-1">
            <Lockup size="lg" />
            <InstitutionName />
          </div>
          {children}
        </div>
      </main>
      <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2">
        <LegalLinks />
        <DevelopedBy />
        <div className="flex gap-2">
          <GuideButton />
          <AboutButton />
        </div>
      </footer>
    </div>
  );
}

/** A part of a protected link: its download URL asked for with the code, then followed. */
async function partUrl(url: string, code: string): Promise<string> {
  const response = await fetch(`${url}?format=json`, linkRequest(code));
  if (!response.ok) throw new Error(`the part's link answered ${response.status}`);
  return ((await response.json()) as { url: string }).url;
}

function PartDownload({ url, code }: { url: string; code: string | null }) {
  const intl = useIntl();
  const start = useMutation({
    mutationFn: () => partUrl(url, code ?? ""),
    onSuccess: (target) => window.location.assign(target),
  });
  const label = (
    <>
      <Download aria-hidden className="size-4" />
      <FormattedMessage {...messages.download} />
    </>
  );
  if (!code) {
    return (
      <a
        href={url}
        rel="noreferrer"
        referrerPolicy="no-referrer"
        className="ms-auto inline-flex items-center gap-1 rounded-control text-sm font-medium underline outline-none focus-visible:focus-ring"
        data-guide="download-part-link"
      >
        {label}
      </a>
    );
  }
  return (
    <span className="ms-auto flex items-center gap-2">
      {start.isError && (
        <span role="alert" className="text-sm text-error-fg">
          {intl.formatMessage(messages.downloadFailed)}
        </span>
      )}
      <Button
        onPress={() => start.mutate()}
        isPending={start.isPending}
        data-guide="download-part-link"
      >
        {label}
      </Button>
    </span>
  );
}

function Index({ token, index, code }: { token: string; index: LinkIndex; code: string | null }) {
  const intl = useIntl();
  const link = `${window.location.origin}/x/${token}`;
  return (
    <>
      <p className="text-sm" data-guide="download-summary">
        {intl.formatMessage(summaryMessage, {
          size: formatBytes(intl, index.size),
          parts: index.parts.length,
          date: intl.formatDate(index.expires, { dateStyle: "long", timeStyle: "short" }),
        })}
      </p>
      <section className="flex flex-col gap-2" data-guide="download-parts">
        <h2 className="text-base font-semibold">
          <FormattedMessage {...messages.parts} />
        </h2>
        <ul className="flex flex-col gap-2">
          {index.parts.map((part) => (
            <li
              key={part.number}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-line p-3 text-sm"
              data-guide="download-part"
            >
              <span className="font-medium">
                {intl.formatMessage(partName, { number: part.number })}
              </span>
              <span className="text-fg-muted">{formatBytes(intl, part.size)}</span>
              <PartDownload url={part.url} code={code} />
              <span className="basis-full break-all font-mono text-xs text-fg-muted">
                <FormattedMessage {...messages.sha256} />: {part.sha256}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.checksums} />
        </p>
      </section>
      <section className="flex flex-col gap-2" data-guide="download-curl">
        <LinkFields link={link} parts={index.parts.length} code={code} />
      </section>
    </>
  );
}

/** The code field of a protected link; the code stays in this page's memory. */
function CodeForm({
  state,
  pending,
  onCode,
}: {
  /** Asked for the first time, after a wrong code, or after too many. */
  state: "code" | "codeWrong" | "tooMany";
  pending: boolean;
  onCode: (code: string) => void;
}) {
  const intl = useIntl();
  const [text, setText] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (text.trim()) onCode(text.trim());
  };
  return (
    <Form onSubmit={submit} className="flex flex-col gap-3" data-guide="download-code">
      <p
        role={state === "code" ? undefined : "alert"}
        className="text-sm font-medium"
        data-guide="download-state"
        data-state={state}
      >
        <FormattedMessage {...messages[state]} />
      </p>
      <TextField
        label={intl.formatMessage(messages.codeLabel)}
        description={intl.formatMessage(messages.codeHelp)}
        value={text}
        onChange={setText}
        autoComplete="off"
        spellCheck="false"
        className="font-mono"
        isRequired
      />
      <Button type="submit" variant="primary" isPending={pending} className="self-start">
        <FormattedMessage {...messages.open} />
      </Button>
    </Form>
  );
}

export function DownloadPage() {
  usePageGuide(TOURS.download);
  const token = window.location.hash.replace(/^#/, "");
  // Each attempt is its own query, so the same code can be tried again.
  const [attempt, setAttempt] = useState<{ code: string | null; n: number }>({
    code: null,
    n: 0,
  });
  const code = attempt.code;
  const outcome = useQuery({
    queryKey: ["download", token, attempt.n],
    queryFn: () => readLink(token, code),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    placeholderData: (previous) => previous,
  });
  const result = outcome.data;
  // A protected link keeps its code field, also when wrong codes were rate-limited.
  const asking =
    result?.kind === "code" ||
    result?.kind === "codeWrong" ||
    (result?.kind === "tooMany" && code !== null);
  return (
    <Shell>
      <section
        className="flex flex-col gap-4 rounded-panel border border-line bg-surface p-6"
        data-guide="download-page"
      >
        <h1 className="text-xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
        {outcome.isPending && !result && (
          <p role="status" className="text-sm text-fg-muted">
            <FormattedMessage {...messages.loading} />
          </p>
        )}
        {outcome.isError && (
          <p role="alert" className="text-sm text-error-fg" data-guide="download-state">
            <FormattedMessage {...messages.failed} />
          </p>
        )}
        {result?.kind === "index" && <Index token={token} index={result.index} code={code} />}
        {asking && (
          <CodeForm
            state={result.kind}
            pending={outcome.isFetching}
            onCode={(given) => setAttempt((last) => ({ code: given, n: last.n + 1 }))}
          />
        )}
        {result && result.kind !== "index" && !asking && (
          <p
            role="alert"
            className="text-sm font-medium"
            data-guide="download-state"
            data-state={result.kind}
          >
            <FormattedMessage {...messages[result.kind]} />
          </p>
        )}
      </section>
    </Shell>
  );
}
