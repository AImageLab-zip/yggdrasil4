/**
 * The task panel's building blocks in annotation mode (spec §12), so every task reads alike: a
 * section is a heading in small capitals with its actions at the end, then rows of 34 px; a field
 * row is a label in a fixed column and its control, on one line.
 */
import { cn } from "@yggdrasil/ui";
import type { LucideIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";

export function PanelSection({
  title,
  icon: Icon,
  actions,
  children,
  className,
  "data-guide": guide,
}: {
  title: ReactNode;
  icon?: LucideIcon | undefined;
  /** Icon buttons at the heading's end. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  "data-guide"?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn("flex flex-col border-b border-line pb-2", className)}
      data-guide={guide}
    >
      <div className="flex min-h-8.5 shrink-0 items-center gap-1.5 ps-3 pe-1.5">
        <h3
          id={id}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-[0.6875rem] font-semibold tracking-wider text-fg-muted uppercase"
        >
          {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
          <span className="wrap-break-word">{title}</span>
        </h3>
        {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** A setting on one line: its name in the label column, then its control. */
export function FieldRow({
  label,
  children,
  className,
  "data-guide": guide,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  "data-guide"?: string;
}) {
  return (
    <div
      className={cn("flex min-h-8.5 min-w-0 items-center gap-2.5 px-3 text-[0.8125rem]", className)}
      data-guide={guide}
    >
      <span className="w-18 shrink-0 wrap-break-word text-fg-muted">{label}</span>
      {children}
    </div>
  );
}

/** A short line of status or help under a section's rows, never wrapping (its whole text as a title). */
export function PanelNote({
  children,
  tone = "muted",
  role,
  "data-guide": guide,
}: {
  children: string;
  tone?: "muted" | "warn" | "error" | "info";
  role?: "status" | "alert";
  "data-guide"?: string;
}) {
  return (
    <p
      role={role}
      title={children}
      className={cn(
        "wrap-break-word px-3 py-1 text-xs",
        tone === "muted" && "text-fg-muted",
        tone === "warn" && "text-warn-fg",
        tone === "error" && "text-error-fg",
        tone === "info" && "text-info-fg",
      )}
      data-guide={guide}
    >
      {children}
    </p>
  );
}

/** The classes of a small segmented choice (`Segmented`), for groups built elsewhere. */
export const SEGMENTED_CLASSES =
  "flex shrink-0 gap-0.5 rounded-[6px] border border-line-strong/50 bg-bark-950/50 p-0.5";
export const SEGMENT_CLASSES =
  "inline-flex h-5.5 cursor-default items-center gap-1 rounded-[4px] px-2 text-xs whitespace-nowrap text-fg-muted outline-none data-disabled:opacity-50 data-focus-visible:focus-ring data-hovered:text-fg data-selected:bg-bark-200 data-selected:text-fg [&_svg]:size-3.5";

/** A small segmented choice of a few words (a tool's mode, a list's scope). */
export function Segmented<K extends string>({
  label,
  options,
  value,
  onChange,
  isDisabled,
  className,
  "data-guide": guide,
}: {
  /** Names the choice for assistive technology. */
  label: string;
  options: readonly {
    readonly id: K;
    readonly label: ReactNode;
    readonly textValue?: string;
    readonly "data-guide"?: string;
  }[];
  value: K;
  onChange: (value: K) => void;
  isDisabled?: boolean;
  className?: string;
  "data-guide"?: string;
}) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      isDisabled={isDisabled}
      onSelectionChange={(keys) => {
        const [key] = [...keys];
        const option = options.find(({ id }) => id === key);
        if (option) onChange(option.id);
      }}
      className={cn(SEGMENTED_CLASSES, className)}
      data-guide={guide}
    >
      {options.map((option) => (
        <ToggleButton
          key={option.id}
          id={option.id}
          className={SEGMENT_CLASSES}
          data-guide={option["data-guide"]}
        >
          {option.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
