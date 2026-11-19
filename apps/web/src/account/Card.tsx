import { cn } from "@yggdrasil/ui";
import type { ReactNode } from "react";

/**
 * A titled panel of the account's pages, as the project overview's cards look: its body may
 * scroll on its own.
 */
export function Card({
  title,
  action,
  children,
  className,
  guide,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  guide?: string;
}) {
  return (
    <section
      className={cn(
        "flex min-h-0 min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4",
        className,
      )}
      data-guide={guide}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}
