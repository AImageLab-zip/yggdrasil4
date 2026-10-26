/**
 * "Polish with the assistant" for the methods paragraph (spec §20, architecture §40): the
 * paragraph the page wrote from its aggregates (counts, the protocol, agreement figures; never a
 * pseudonym, answer or annotator) goes to the instance's LLM assistant, which rewrites it as
 * prose for a paper. The polished text is offered for copying only when it keeps every figure of
 * the original; otherwise the page says which are missing. The dataset card keeps the generated
 * paragraph. Task and label names are the manifest's: a project that encrypts them asks first.
 */
import { useQuery } from "@tanstack/react-query";
import { Button } from "@yggdrasil/ui";
import { Copy, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, unwrap } from "../api/client.ts";
import {
  AssistantNotice,
  assistantError,
  assistantMessages,
  assistantQuery,
  EncryptedConsent,
  textMessage,
  turnText,
  UsageLine,
} from "../assistant/assistant.tsx";
import { useLocale } from "../i18n/index.ts";
import { isVisitor, type Project } from "../projects/data.ts";
import { manifestQuery } from "../projects/published.ts";
import { hasEncryptedText } from "../wizard/text.ts";

const messages = defineMessages({
  polish: { id: "stats.polish.run", defaultMessage: "Polish with the assistant" },
  stop: { id: "stats.polish.stop", defaultMessage: "Stop" },
  title: { id: "stats.polish.title", defaultMessage: "Polished paragraph" },
  copy: { id: "stats.polish.copy", defaultMessage: "Copy polished paragraph" },
  copied: { id: "stats.polish.copied", defaultMessage: "Copied." },
  empty: { id: "stats.polish.empty", defaultMessage: "The assistant wrote nothing. Try again." },
});

const missingMessage = defineMessage<{ figures: string }>({
  id: "stats.polish.missing",
  defaultMessage:
    "The polished text drops or changes figures of the original ({figures}): use the generated paragraph, or polish again.",
});

const FIGURE = /\d+(?:[.,]\d+)*/g;

/** The figures of `original` that `polished` does not hold, each once. */
export function missingFigures(original: string, polished: string): string[] {
  const kept = new Set(polished.match(FIGURE) ?? []);
  return [...new Set(original.match(FIGURE) ?? [])].filter((figure) => !kept.has(figure));
}

export function PolishParagraph({
  project,
  paragraph,
}: {
  readonly project: Pick<Project, "id" | "manifestVersion" | "membership">;
  readonly paragraph: string;
}) {
  const intl = useIntl();
  const locale = useLocale();
  const assistant = useQuery(assistantQuery);
  const version = project.manifestVersion ?? 0;
  const published = useQuery({ ...manifestQuery(project.id, version), enabled: version > 0 });
  const encrypted = hasEncryptedText(published.data?.manifest ?? "");
  const [open, setOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{
    text: string;
    source: string;
    usage: { inputTokens: number; outputTokens: number };
  } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  // Visitors of a demo project have no assistant there (the route refuses them).
  if (!assistant.data?.enabled || isVisitor(project)) return null;
  const host = assistant.data.host ?? "";
  const model = assistant.data.model ?? "";

  const run = async () => {
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setFailure(null);
    setResult(null);
    setCopied(false);
    try {
      const turn = unwrap(
        await api.POST("/v1/projects/{project_id}/llm/polish", {
          params: { path: { project_id: project.id } },
          body: { messages: [textMessage(paragraph)], locale },
          signal: controller.signal,
        }),
      );
      const text = turnText(turn.content);
      if (turn.stop === "refusal") setFailure(intl.formatMessage(assistantMessages.refusal));
      else if (turn.stop === "max-tokens")
        setFailure(intl.formatMessage(assistantMessages.maxTokens));
      else if (!text) setFailure(intl.formatMessage(messages.empty));
      else setResult({ text, source: paragraph, usage: turn.usage });
    } catch (error) {
      setFailure(assistantError(intl, error, controller.signal.aborted));
    } finally {
      abort.current = null;
      setRunning(false);
    }
  };

  // A result for another paragraph (the filters changed) is no longer offered.
  const current = result && result.source === paragraph ? result : null;
  const missing = current ? missingFigures(paragraph, current.text) : [];
  return (
    <div className="flex max-w-prose flex-col gap-2" data-guide="stats-polish">
      {!open ? (
        <div>
          <Button variant="secondary" onPress={() => setOpen(true)}>
            <Sparkles aria-hidden />
            <FormattedMessage {...messages.polish} />
          </Button>
        </div>
      ) : (
        <>
          <AssistantNotice host={host} model={model} />
          {encrypted && <EncryptedConsent host={host} consent={consent} onChange={setConsent} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              isDisabled={running || (encrypted && !consent)}
              onPress={() => void run()}
            >
              <Sparkles aria-hidden />
              <FormattedMessage {...messages.polish} />
            </Button>
            {running && (
              <>
                <Button variant="ghost" onPress={() => abort.current?.abort()}>
                  <FormattedMessage {...messages.stop} />
                </Button>
                <p role="status" className="text-sm text-fg-muted">
                  <FormattedMessage {...assistantMessages.working} />
                </p>
              </>
            )}
          </div>
        </>
      )}
      {failure && (
        <p role="alert" className="text-sm text-error-fg">
          {failure}
        </p>
      )}
      {current && !running && (
        <section className="flex flex-col gap-2" data-guide="stats-polish-result">
          <h3 className="text-sm font-medium">
            <FormattedMessage {...messages.title} />
          </h3>
          <p className="rounded-control border border-line bg-surface p-3 text-sm">
            {current.text}
          </p>
          {missing.length > 0 ? (
            <p role="alert" className="text-sm text-warn-fg">
              {intl.formatMessage(missingMessage, { figures: missing.slice(0, 8).join(", ") })}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                onPress={() =>
                  void navigator.clipboard?.writeText(current.text).then(
                    () => setCopied(true),
                    () => setCopied(false),
                  )
                }
              >
                <Copy aria-hidden />
                <FormattedMessage {...messages.copy} />
              </Button>
              {copied && (
                <span role="status" className="text-sm text-fg-muted">
                  <FormattedMessage {...messages.copied} />
                </span>
              )}
            </div>
          )}
          <UsageLine usage={current.usage} />
        </section>
      )}
    </div>
  );
}
