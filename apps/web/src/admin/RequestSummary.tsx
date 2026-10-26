/**
 * A project request's summary by the instance's LLM assistant (spec §16, architecture §40), for
 * the superadmin deciding on it: what the project needs and what to check or ask. The server
 * builds the message from the request's project fields, never the requester's name, address or
 * institution; the summary is shown here and not stored.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@yggdrasil/ui";
import { Sparkles } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, unwrap } from "../api/client.ts";
import {
  assistantError,
  assistantMessages,
  assistantQuery,
  UsageLine,
} from "../assistant/assistant.tsx";
import { useLocale } from "../i18n/index.ts";

const messages = defineMessages({
  run: { id: "console.request.summarize", defaultMessage: "Summarize with the assistant" },
  title: { id: "console.request.summaryTitle", defaultMessage: "The assistant's summary" },
  empty: { id: "console.request.summaryEmpty", defaultMessage: "The assistant wrote nothing." },
});

const noticeMessage = defineMessage<{ host: string; model: string }>({
  id: "console.request.summaryNotice",
  defaultMessage:
    "The request's project fields go to {host} (model {model}); the requester's name, address and institution do not.",
});

export function RequestSummary({ requestId }: { requestId: string }) {
  const intl = useIntl();
  const locale = useLocale();
  const assistant = useQuery(assistantQuery);
  const summary = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/admin/project-requests/{request_id}/llm/summary", {
          params: { path: { request_id: requestId }, query: { locale } },
        }),
      ),
  });
  if (!assistant.data?.enabled) return null;
  const result = summary.data;
  return (
    <section className="flex max-w-prose flex-col gap-2" data-guide="console-request-summary">
      <p className="text-sm text-fg-muted">
        {intl.formatMessage(noticeMessage, {
          host: assistant.data.host ?? "",
          model: assistant.data.model ?? "",
        })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button isDisabled={summary.isPending} onPress={() => summary.mutate()}>
          <Sparkles aria-hidden />
          <FormattedMessage {...messages.run} />
        </Button>
        {summary.isPending && (
          <p role="status" className="text-sm text-fg-muted">
            <FormattedMessage {...assistantMessages.working} />
          </p>
        )}
      </div>
      {summary.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {assistantError(intl, summary.error)}
        </p>
      )}
      {result && (
        <div className="flex flex-col gap-1 rounded-panel border border-line bg-surface p-3">
          <h3 className="text-sm font-medium">
            <FormattedMessage {...messages.title} />
          </h3>
          {result.stop === "refusal" ? (
            <p className="text-sm">
              <FormattedMessage {...assistantMessages.refusal} />
            </p>
          ) : (
            <p className="whitespace-pre-wrap text-sm">
              {result.text || intl.formatMessage(messages.empty)}
            </p>
          )}
          <UsageLine usage={result.usage} />
        </div>
      )}
    </section>
  );
}
