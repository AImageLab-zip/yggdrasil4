/**
 * An export link's page (spec §14, architecture §18), signed out: a browser following
 * `/x/<token>` is sent here with the token in the fragment (`/download#<token>`), which browsers
 * never send to a server. The page reads the link's JSON index from the API and shows the size,
 * the parts with their SHA-256s, the expiry and the curl command to copy; an expired, revoked or
 * unknown link says so plainly. Downloads go through the part links (`/x/<token>/<n>`), which
 * answer with a redirect to the storage host.
 */
import { useQuery } from "@tanstack/react-query";
import { Lockup } from "@yggdrasil/ui";
import { Download } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { formatBytes } from "../admin/format.ts";
import type { Schemas } from "../api/client.ts";
import { LinkFields } from "../export/LinkFields.tsx";
import { GuideButton, usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { AboutButton } from "../shell/AboutDialog.tsx";
import { LegalLinks } from "../shell/LegalLinks.tsx";

type LinkIndex = Schemas["LinkIndex"];

const TOKEN = /^ygx_[A-Za-z0-9_-]{43}$/;

const messages = defineMessages({
  title: { id: "download.title", defaultMessage: "Export download" },
  intro: {
    id: "download.intro",
    defaultMessage:
      "A plain zip archive exported from a Yggdrasil project. Whoever has this link can download it until it expires.",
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
    defaultMessage: "Too many unknown links from this network. Wait a minute and try again.",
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
      readonly kind: "unknown" | "revoked" | "expired" | "gone" | "notReady" | "tooMany" | "failed";
    };

async function readLink(token: string): Promise<Outcome> {
  if (!TOKEN.test(token)) return { kind: "unknown" };
  const response = await fetch(`/x/${token}?format=json`, {
    headers: { Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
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
          <Lockup size="lg" />
          {children}
        </div>
      </main>
      <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2">
        <LegalLinks />
        <div className="flex gap-2">
          <GuideButton />
          <AboutButton />
        </div>
      </footer>
    </div>
  );
}

function Index({ token, index }: { token: string; index: LinkIndex }) {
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
              <a
                href={part.url}
                rel="noreferrer"
                referrerPolicy="no-referrer"
                className="ms-auto inline-flex items-center gap-1 rounded-control text-sm font-medium underline outline-none focus-visible:focus-ring"
                data-guide="download-part-link"
              >
                <Download aria-hidden className="size-4" />
                <FormattedMessage {...messages.download} />
              </a>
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
        <LinkFields link={link} parts={index.parts.length} />
      </section>
    </>
  );
}

export function DownloadPage() {
  usePageGuide(TOURS.download);
  const token = window.location.hash.replace(/^#/, "");
  const outcome = useQuery({
    queryKey: ["download", token],
    queryFn: () => readLink(token),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const result = outcome.data;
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
        {outcome.isPending && (
          <p role="status" className="text-sm text-fg-muted">
            <FormattedMessage {...messages.loading} />
          </p>
        )}
        {outcome.isError && (
          <p role="alert" className="text-sm text-error-fg" data-guide="download-state">
            <FormattedMessage {...messages.failed} />
          </p>
        )}
        {result?.kind === "index" && <Index token={token} index={result.index} />}
        {result && result.kind !== "index" && (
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
