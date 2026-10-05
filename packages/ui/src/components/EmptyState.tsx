import type { LucideIcon } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn, type GuideProps } from "../cn.ts";

export interface EmptyStateProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "title" | "children">,
    GuideProps {
  /** What is empty, as a short sentence ("No patients yet."). */
  title: ReactNode;
  /** The next action: what to do, or who does it, to fill it. */
  description?: ReactNode;
  icon?: LucideIcon;
  /** Controls for that action (a button or a link). */
  action?: ReactNode;
  /** `compact` for panels and lists (the task panel, a worklist), `page` for a page's content. */
  size?: "compact" | "page";
}

/**
 * The state of a list, panel or page with nothing in it yet, which says what comes next (spec
 * §12). It is announced politely, since it often replaces content that was loading.
 */
export function EmptyState({
  title,
  description,
  icon: Icon,
  action,
  size = "page",
  className,
  ...props
}: EmptyStateProps) {
  const page = size === "page";
  return (
    <div
      role="status"
      {...props}
      className={cn(
        "flex flex-col gap-1.5 text-sm",
        page &&
          "items-center rounded-panel border border-dashed border-line-strong p-6 text-center",
        className,
      )}
    >
      {Icon && (
        <Icon aria-hidden className={cn("shrink-0 text-fg-muted", page ? "size-6" : "size-4")} />
      )}
      <p className="font-medium text-fg">{title}</p>
      {description && <p className="max-w-prose text-fg-muted">{description}</p>}
      {action && (
        <div className={cn("flex flex-wrap gap-2 pt-1", page && "justify-center")}>{action}</div>
      )}
    </div>
  );
}
