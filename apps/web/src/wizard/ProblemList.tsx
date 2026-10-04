/** The problems the client finds in the manifest draft, each with its JSON pointer. */
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import type { DraftProblem } from "./manifest.ts";

const ruleMessages: Readonly<Record<string, MessageDescriptor>> = defineMessages({
  "duplicate-id": { id: "wizard.problem.duplicateId", defaultMessage: "This ID is used twice." },
  "unknown-ref": {
    id: "wizard.problem.unknownRef",
    defaultMessage: "Refers to something the manifest does not define.",
  },
  "show-if-self": {
    id: "wizard.problem.showIfSelf",
    defaultMessage: "A condition cannot refer to its own item.",
  },
  "show-if-cycle": {
    id: "wizard.problem.showIfCycle",
    defaultMessage: "Show-if conditions depend on each other in a cycle.",
  },
  bounds: { id: "wizard.problem.bounds", defaultMessage: "The minimum exceeds the maximum." },
  version: {
    id: "wizard.problem.version",
    defaultMessage: "The manifest version must be one more than the published one.",
  },
  "plugin-id": {
    id: "wizard.problem.pluginId",
    defaultMessage: "The plugin does not offer this ID or annotation type.",
  },
  "unknown-plugin": {
    id: "wizard.problem.unknownPlugin",
    defaultMessage: "No built-in plugin or annotation type has this ID.",
  },
  "encrypted-epoch": {
    id: "wizard.problem.encryptedEpoch",
    defaultMessage: "Encrypted under a key epoch the project does not have.",
  },
});

const messages = defineMessages({
  label: { id: "wizard.problem.label", defaultMessage: "Problems in the manifest draft" },
  json: { id: "wizard.problem.json", defaultMessage: "The draft is not valid JSON." },
  document: { id: "wizard.problem.document", defaultMessage: "(the whole manifest)" },
});

const schemaMessage = defineMessage<{ detail: string }>({
  id: "wizard.problem.schema",
  defaultMessage: "Does not match the manifest schema: {detail}.",
});

const serverMessage = defineMessage<{ detail: string }>({
  id: "wizard.problem.server",
  defaultMessage: "Refused by the server: {detail}",
});

const usesMessage = defineMessage<{ count: number; id: string }>({
  id: "wizard.problem.uses",
  defaultMessage:
    "{count, plural, one {# annotation uses} other {# annotations use}} {id}, so it cannot be removed.",
});

const unreadableMessage = defineMessage<{ count: number }>({
  id: "wizard.problem.unreadable",
  defaultMessage:
    "{count, plural, one {# annotation of this task could not be read} other {# annotations of this task could not be read}}, so none of its options, levels or labels can be removed.",
});

/** A problem in words, for a list or a field's error message. */
export function describeProblem(intl: ReturnType<typeof useIntl>, problem: DraftProblem): string {
  if (problem.source === "json") return intl.formatMessage(messages.json);
  if (problem.source === "uses" && problem.uses) {
    const { id, count } = problem.uses;
    return id === undefined
      ? intl.formatMessage(unreadableMessage, { count })
      : intl.formatMessage(usesMessage, { count, id });
  }
  const rule = problem.source === "schema" ? undefined : ruleMessages[problem.code];
  if (rule) return intl.formatMessage(rule);
  if (problem.source === "server")
    return intl.formatMessage(serverMessage, { detail: problem.detail });
  return intl.formatMessage(schemaMessage, { detail: problem.detail });
}

export function ProblemList({ problems }: { problems: readonly DraftProblem[] }) {
  const intl = useIntl();
  if (problems.length === 0) return null;
  return (
    <ul
      aria-label={intl.formatMessage(messages.label)}
      className="flex flex-col gap-1 rounded-panel border border-error/40 bg-error/10 p-3 text-sm text-error-fg"
      data-guide="manifest-problems"
    >
      {problems.map((problem) => (
        <li
          key={`${problem.pointer} ${problem.code} ${problem.uses?.id ?? problem.detail}`}
          className="flex flex-wrap gap-x-2"
        >
          <code className="font-mono text-xs">
            {problem.pointer || <FormattedMessage {...messages.document} />}
          </code>
          <span>{describeProblem(intl, problem)}</span>
        </li>
      ))}
    </ul>
  );
}
