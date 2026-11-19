/**
 * In-app help (architecture §40): a question about the app, answered by the instance's LLM
 * assistant from the documentation bundled with this build (`docs.ts`), which the model reads
 * through tools that run here. Only the question and documentation pages go to the provider:
 * the model sees no project, image or annotation. Follow-up questions continue the conversation
 * in this page's memory; the question being typed autosaves on the device (draft kind
 * `help-form`). Shown when the operator turned the assistant on, to standard accounts only: in the
 * header and in the workspace's top bar. A question asked from the workspace sends the question
 * alone, never the item, image or task on screen.
 */
import { useQuery } from "@tanstack/react-query";
import { Button, Dialog, Modal, TextArea } from "@yggdrasil/ui";
import { MessageCircleQuestion } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, unwrap } from "../api/client.ts";
import { instanceQuery } from "../api/instance.ts";
import { beforeLock, keyWorker } from "../crypto/keys.ts";
import { useLocale } from "../i18n/index.ts";
import {
  AssistantNotice,
  assistantError,
  assistantMessages,
  assistantQuery,
  converse,
  type Message,
  outcomeFailure,
  textMessage,
  UsageLine,
} from "./assistant.tsx";
import { type DocPage, docPages, runDocTool } from "./docs.ts";

const messages = defineMessages({
  open: { id: "assistant.help.open", defaultMessage: "Ask" },
  title: { id: "assistant.help.title", defaultMessage: "Ask about Yggdrasil" },
  intro: {
    id: "assistant.help.intro",
    defaultMessage:
      "Ask how to do something in the app. The assistant answers from the documentation; it cannot see your projects.",
  },
  question: { id: "assistant.help.question", defaultMessage: "Question" },
  ask: { id: "assistant.help.ask", defaultMessage: "Ask" },
  stop: { id: "assistant.help.stop", defaultMessage: "Stop" },
  restart: { id: "assistant.help.restart", defaultMessage: "New conversation" },
  close: { id: "assistant.help.close", defaultMessage: "Close" },
  you: { id: "assistant.help.you", defaultMessage: "You" },
  answer: { id: "assistant.help.answer", defaultMessage: "Assistant" },
  pages: { id: "assistant.help.pages", defaultMessage: "Pages it read" },
  reading: { id: "assistant.help.reading", defaultMessage: "Reading the documentation" },
});

interface Exchange {
  readonly question: string;
  readonly answer: string;
  readonly pages: readonly DocPage[];
}

interface HelpForm {
  readonly v: 1;
  readonly question: string;
}

function decodeHelpForm(text: string | null): string {
  if (!text) return "";
  try {
    const stored = JSON.parse(text) as Partial<HelpForm>;
    return stored.v === 1 && typeof stored.question === "string" ? stored.question : "";
  } catch {
    return "";
  }
}

/** Keeps the question in the device draft 250 ms after each change, and before the keys lock. */
function useQuestionAutosave(userId: string, question: string, ready: boolean) {
  const latest = useRef(question);
  latest.current = question;
  useEffect(() => {
    if (!ready) return;
    const save = () =>
      keyWorker()
        .saveDraft("help-form", userId, JSON.stringify({ v: 1, question: latest.current }))
        .catch(() => undefined);
    const write = () => void save();
    const timer = window.setTimeout(write, 250);
    window.addEventListener("pagehide", write);
    const stop = beforeLock(save);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", write);
      stop();
    };
  }, [userId, question, ready]);
}

/**
 * The instance's assistant model, when the account may ask it (standard accounts of an instance
 * with an assistant); null otherwise.
 */
export function useHelpAssistant(
  me: { id: string; tier: string } | null | undefined,
): { model: string } | null {
  const assistant = useQuery(assistantQuery);
  if (!me || me.tier === "demo" || !assistant.data?.enabled) return null;
  return { model: assistant.data.model ?? "" };
}

/**
 * The header button, for standard accounts of an instance with an assistant. `compact` (the
 * workspace's top bar, which has no pixel to spare) names it for assistive technology only.
 */
export function HelpButton({
  me,
  compact = false,
  guide = "nav-help",
}: {
  me: { id: string; tier: string } | null | undefined;
  compact?: boolean;
  /** Its `data-guide` anchor. */
  guide?: string;
}) {
  const assistant = useQuery(assistantQuery);
  const [open, setOpen] = useState(false);
  if (!me || me.tier === "demo" || !assistant.data?.enabled) return null;
  return (
    <>
      <Button variant="ghost" onPress={() => setOpen(true)} data-guide={guide}>
        <MessageCircleQuestion aria-hidden />
        <span className={compact ? "sr-only" : "max-sm:sr-only"}>
          <FormattedMessage {...messages.open} />
        </span>
      </Button>
      {open && (
        <HelpDialog
          userId={me.id}
          model={assistant.data.model ?? ""}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** The question dialog; the Help menu opens it. */
export function HelpDialog({
  userId,
  model,
  onClose,
}: {
  userId: string;
  model: string;
  onClose: () => void;
}) {
  const intl = useIntl();
  const locale = useLocale();
  const instance = useQuery(instanceQuery);
  const [question, setQuestion] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [conversation, setConversation] = useState<readonly Message[]>([]);
  const [exchanges, setExchanges] = useState<readonly Exchange[]>([]);
  const [usage, setUsage] = useState({ inputTokens: 0, outputTokens: 0 });
  const [running, setRunning] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    keyWorker()
      .loadDraft("help-form", userId)
      .catch(() => null)
      .then((stored) => {
        if (!live) return;
        setQuestion(decodeHelpForm(stored));
        setLoaded(true);
      });
    return () => {
      live = false;
      abort.current?.abort();
    };
  }, [userId]);
  useQuestionAutosave(userId, question, loaded);

  const docsLink = (path: string) =>
    instance.data?.siteUrl
      ? `${instance.data.siteUrl}${locale === "it" ? "/it" : ""}/docs/${path ? `${path}/` : ""}`
      : null;

  const ask = async () => {
    const asked = question.trim();
    const controller = new AbortController();
    abort.current = controller;
    setFailure(null);
    setRunning(intl.formatMessage(assistantMessages.working));
    const read: DocPage[] = [];
    try {
      const pages = await docPages(locale);
      const outcome = await converse(
        {
          send: async (messages) =>
            unwrap(
              await api.POST("/v1/llm/help", {
                body: { messages: [...messages], locale },
                signal: controller.signal,
              }),
            ),
          runTool: (call) =>
            runDocTool(pages, call, (page) => {
              if (!read.includes(page)) read.push(page);
            }),
          onTools: () => setRunning(intl.formatMessage(messages.reading)),
          signal: controller.signal,
        },
        [...conversation, textMessage(asked)],
      );
      setUsage((before) => ({
        inputTokens: before.inputTokens + outcome.usage.inputTokens,
        outputTokens: before.outputTokens + outcome.usage.outputTokens,
      }));
      if (outcome.failure) {
        setFailure(outcomeFailure(intl, outcome.failure));
        return;
      }
      setConversation(outcome.messages);
      setExchanges((before) => [...before, { question: asked, answer: outcome.text, pages: read }]);
      setQuestion("");
    } catch (error) {
      setFailure(assistantError(intl, error, controller.signal.aborted));
    } finally {
      abort.current = null;
      setRunning(null);
    }
  };

  return (
    <Modal
      isOpen
      onOpenChange={(open) => !open && onClose()}
      className="max-w-2xl"
      data-guide="help-dialog"
    >
      <Dialog title={intl.formatMessage(messages.title)}>
        <div className="flex max-h-[75vh] flex-col gap-3 overflow-y-auto pe-1">
          <p className="text-sm">
            <FormattedMessage {...messages.intro} />
          </p>
          <AssistantNotice model={model} />
          {exchanges.length > 0 && (
            <ol className="flex flex-col gap-3" data-guide="help-answers">
              {exchanges.map((exchange, index) => (
                <li key={index} className="flex flex-col gap-1 text-sm">
                  <p>
                    <span className="font-medium">
                      <FormattedMessage {...messages.you} />:
                    </span>{" "}
                    <span className="whitespace-pre-wrap">{exchange.question}</span>
                  </p>
                  <div className="rounded-control border border-line bg-surface p-2">
                    <p className="font-medium">
                      <FormattedMessage {...messages.answer} />
                    </p>
                    <p className="whitespace-pre-wrap">{exchange.answer}</p>
                    {exchange.pages.length > 0 && (
                      <p className="mt-1 text-fg-muted">
                        <FormattedMessage {...messages.pages} />:{" "}
                        {exchange.pages.map((page, n) => {
                          const href = docsLink(page.path);
                          return (
                            <span key={page.path}>
                              {n > 0 && ", "}
                              {href ? (
                                <a
                                  href={href}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="underline underline-offset-2"
                                >
                                  {page.title}
                                </a>
                              ) : (
                                page.title
                              )}
                            </span>
                          );
                        })}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
          <TextArea
            label={intl.formatMessage(messages.question)}
            value={question}
            onChange={setQuestion}
            rows={3}
            isDisabled={!loaded || running !== null}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              isDisabled={!loaded || running !== null || !question.trim()}
              onPress={() => void ask()}
            >
              <FormattedMessage {...messages.ask} />
            </Button>
            {running !== null && (
              <>
                <Button variant="ghost" onPress={() => abort.current?.abort()}>
                  <FormattedMessage {...messages.stop} />
                </Button>
                <p role="status" className="text-sm text-fg-muted">
                  {running}
                </p>
              </>
            )}
            {exchanges.length > 0 && running === null && (
              <Button
                variant="ghost"
                onPress={() => {
                  setConversation([]);
                  setExchanges([]);
                  setUsage({ inputTokens: 0, outputTokens: 0 });
                }}
              >
                <FormattedMessage {...messages.restart} />
              </Button>
            )}
          </div>
          {failure && (
            <p role="alert" className="text-sm text-error-fg">
              {failure}
            </p>
          )}
          {usage.inputTokens + usage.outputTokens > 0 && <UsageLine usage={usage} />}
          <div className="flex justify-end">
            <Button variant="ghost" onPress={onClose}>
              <FormattedMessage {...messages.close} />
            </Button>
          </div>
        </div>
      </Dialog>
    </Modal>
  );
}
