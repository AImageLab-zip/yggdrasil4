import type { LucideIcon } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn, type GuideProps } from "../cn.ts";

export interface PageStateProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "title" | "children">,
    GuideProps {
  /** What happened, as the page's heading ("No access to this project"). */
  title: ReactNode;
  /** Why, and who can change it, in one line. */
  description?: ReactNode;
  icon?: LucideIcon;
  /** The way on: a link back, a reload button. */
  action?: ReactNode;
  /** Below the action: technical details, a disclosure. */
  details?: ReactNode;
}

/**
 * A whole page that cannot show its content: not found, not allowed, failed to load. One pattern
 * everywhere: an icon, the heading (the page's `h1`), one line saying why and who can help, and
 * the way on. Lists and panels with nothing in them yet use `EmptyState` instead.
 */
export function PageState({
  title,
  description,
  icon: Icon,
  action,
  details,
  className,
  ...props
}: PageStateProps) {
  return (
    <div
      {...props}
      className={cn("mx-auto flex max-w-md flex-col items-center gap-2 p-8 text-center", className)}
    >
      {Icon && <Icon aria-hidden className="size-8 shrink-0 text-fg-muted" />}
      <h1 className="text-xl font-semibold text-fg">{title}</h1>
      {description && <p className="max-w-prose text-sm text-fg-muted">{description}</p>}
      {action && <div className="flex flex-wrap justify-center gap-2 pt-2">{action}</div>}
      {details && <div className="w-full pt-2 text-start">{details}</div>}
    </div>
  );
}
