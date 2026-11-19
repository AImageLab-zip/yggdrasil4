/**
 * The manifest as text, beside Settings' form and in Review: YAML by default (`yaml.ts`), the
 * exact JSON on request, whether it passes this app's checks and, while a next version is
 * drafted, the YAML lines that differ from the published version.
 */
import { Link } from "@tanstack/react-router";
import { Badge, cn, ToggleButton } from "@yggdrasil/ui";
import { Check } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { ToggleButtonGroup } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { lineDiff } from "./lineDiff.ts";
import { blocksPublishing } from "./manifest.ts";
import { HelpTip, type WizardState } from "./parts.tsx";
import { manifestYaml } from "./yaml.ts";

const messages = defineMessages({
  title: { id: "wizard.panel.title", defaultMessage: "Manifest" },
  valid: { id: "wizard.panel.valid", defaultMessage: "Valid" },
  format: { id: "wizard.panel.format", defaultMessage: "Format" },
  yaml: { id: "wizard.panel.yaml", defaultMessage: "YAML" },
  json: { id: "wizard.panel.json", defaultMessage: "JSON" },
});

const problemsMessage = defineMessage<{ count: number }>({
  id: "wizard.panel.problems",
  defaultMessage: "{count, plural, one {# problem} other {# problems}}",
});

const changesMessage = defineMessage<{ version: number }>({
  id: "wizard.panel.changes",
  defaultMessage: "Diff v{version}",
});

const removedMessage = defineMessage<{ count: number }>({
  id: "wizard.panel.removed",
  defaultMessage: "{count, plural, one {# line removed} other {# lines removed}}",
});

const segment = "h-7 px-2 text-xs";

/**
 * The manifest view. `panel` is Settings' side panel (it fills its column); otherwise it is a
 * card of its own, in Review.
 */
export function ManifestPanel({
  wizard,
  panel = true,
  help,
}: {
  wizard: WizardState;
  panel?: boolean;
  /** A longer explanation, behind the title's "?" button. */
  help?: ReactNode;
}) {
  const intl = useIntl();
  const [changes, setChanges] = useState(true);
  const [format, setFormat] = useState<"yaml" | "json">("yaml");
  const version = wizard.project.manifestVersion ?? 0;
  const yaml = useMemo(() => manifestYaml(wizard.exact), [wizard.exact]);
  const lines = useMemo(() => yaml.split("\n"), [yaml]);
  const diff = useMemo(
    () =>
      wizard.editing && wizard.base !== undefined
        ? lineDiff(manifestYaml(wizard.base), yaml)
        : null,
    [wizard.editing, wizard.base, yaml],
  );
  const blocking = wizard.readOnly ? 0 : wizard.problems.filter(blocksPublishing).length;
  const shown = format === "yaml" && changes && diff !== null;
  const scroller =
    "m-0 min-h-0 overflow-auto py-3 font-mono text-xs leading-relaxed outline-none focus-visible:focus-ring";
  return (
    <section
      aria-label={intl.formatMessage(messages.title)}
      className={cn(
        "flex min-h-0 flex-col bg-surface text-fg",
        panel
          ? "border-line max-md:border-t md:w-[22rem] md:shrink-0 md:border-s 2xl:w-[30rem]"
          : "rounded-panel border border-line xl:sticky xl:top-0 xl:max-h-[calc(100dvh-9rem)]",
      )}
      data-guide={panel ? "manifest-panel" : "wizard-json"}
    >
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-xs">
        <h2 className="text-sm font-semibold">
          <FormattedMessage {...messages.title} />
        </h2>
        {help && <HelpTip topic={intl.formatMessage(messages.title)}>{help}</HelpTip>}
        {blocking === 0 ? (
          <Badge tone="ok">
            <Check aria-hidden />
            <FormattedMessage {...messages.valid} />
          </Badge>
        ) : (
          <Link
            to="/projects/$projectId/setup"
            params={{ projectId: wizard.project.id }}
            search={{ step: "review" }}
            className="rounded-control text-warn-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
          >
            {intl.formatMessage(problemsMessage, { count: blocking })}
          </Link>
        )}
        <div className="flex-1" />
        {diff && format === "yaml" && (
          <ToggleButton
            isSelected={changes}
            onChange={setChanges}
            className={segment}
            data-guide="manifest-panel-changes"
          >
            {intl.formatMessage(changesMessage, { version })}
          </ToggleButton>
        )}
        <ToggleButtonGroup
          aria-label={intl.formatMessage(messages.format)}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[format]}
          onSelectionChange={(keys) => {
            const next = [...keys][0];
            if (next === "yaml" || next === "json") setFormat(next);
          }}
          className="flex"
          data-guide="manifest-format"
        >
          <ToggleButton id="yaml" className={segment}>
            <FormattedMessage {...messages.yaml} />
          </ToggleButton>
          <ToggleButton id="json" className={segment}>
            <FormattedMessage {...messages.json} />
          </ToggleButton>
        </ToggleButtonGroup>
      </header>
      {format === "json" ? (
        <pre
          className={cn(scroller, "flex-1 whitespace-pre-wrap break-all px-3")}
          data-guide="manifest-json"
          // A scrollable region must be reachable by keyboard.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable content
          tabIndex={0}
          dir="ltr"
        >
          {wizard.exact}
        </pre>
      ) : (
        <pre
          className={cn(scroller, "flex-1")}
          data-guide="manifest-yaml"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable content
          tabIndex={0}
          dir="ltr"
        >
          {lines.map((line, index) => {
            const added = shown && diff.added[index];
            return (
              <span
                // Lines have no identity beyond their place.
                key={index}
                className={cn(
                  "block border-s-[3px] pe-3",
                  added ? "border-ok bg-ok/15" : "border-transparent",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "inline-block w-9 select-none pe-3 text-end",
                    added ? "text-fg" : "text-fg-muted",
                  )}
                >
                  {index + 1}
                </span>
                {line}
              </span>
            );
          })}
        </pre>
      )}
      {shown && diff.removed > 0 && (
        <p className="shrink-0 border-t border-line px-3 py-2 text-xs text-fg-muted">
          {intl.formatMessage(removedMessage, { count: diff.removed })}
        </p>
      )}
    </section>
  );
}
