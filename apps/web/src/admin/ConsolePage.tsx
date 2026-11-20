/**
 * The frame of a console page: a title with its badges, one line of help, the page's actions,
 * and the content filling the rest of the window. On a desktop window the page itself never
 * scrolls, its panels do; on a narrow or short one (a phone, 200 % zoom) the page scrolls and
 * each panel takes its natural height, so no panel shrinks to its title bar.
 */
import { Link, type LinkProps } from "@tanstack/react-router";
import { cn } from "@yggdrasil/ui";
import { ChevronLeft } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

const CONTROLS =
  'a[href], button:not([disabled]), input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';

export function ConsolePage({
  title,
  badges,
  help,
  actions,
  back,
  guide,
  className,
  children,
}: {
  title: ReactNode;
  badges?: ReactNode;
  /** One line at most: longer explanations belong to the page's guide. */
  help?: ReactNode;
  actions?: ReactNode;
  /** The list a detail page belongs to. */
  back?: { to: LinkProps["to"]; label: ReactNode };
  guide?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="flex flex-col gap-3 lg:[@media(min-height:36rem)]:h-full lg:[@media(min-height:36rem)]:min-h-0"
      data-guide={guide}
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {back && (
            <Link
              to={back.to}
              className="inline-flex min-h-6 items-center gap-0.5 self-start rounded-control py-1 text-xs text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
            >
              <ChevronLeft aria-hidden className="size-3.5 rtl:-scale-x-100" />
              {back.label}
            </Link>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {/* The title wraps: on a detail page it names what the actions act on. */}
            <h1 className="min-w-0 text-2xl font-semibold break-words">{title}</h1>
            {badges}
          </div>
          {help && <p className="truncate text-sm text-fg-muted">{help}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className={cn("flex min-h-0 flex-1 flex-col gap-3", className)}>{children}</div>
    </div>
  );
}

/** A bordered panel that scrolls its own content when it is taller than its share. */
export function Panel({
  title,
  actions,
  className,
  bodyClassName,
  guide,
  labelledBy,
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
  guide?: string;
  /** The heading's ID, so the panel is a named region. */
  labelledBy?: string;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [focusable, setFocusable] = useState(false);
  // After every render: whether the body holds anything a Tab reaches.
  useLayoutEffect(() => {
    const holdsControl = body.current?.querySelector(CONTROLS) != null;
    if (holdsControl === focusable) setFocusable(!holdsControl);
  });
  return (
    <section
      aria-labelledby={labelledBy}
      className={cn(
        "flex min-h-0 min-w-0 flex-col rounded-panel border border-line bg-surface",
        className,
      )}
      data-guide={guide}
    >
      {(title || actions) && (
        <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
          {title && (
            <h2 id={labelledBy} className="me-auto text-sm font-semibold">
              {title}
            </h2>
          )}
          {actions}
        </div>
      )}
      <div
        ref={body}
        // A body without a control takes focus itself, so a keyboard can scroll it (WCAG 2.1.1;
        // browsers such as Safari do not focus scrollers on their own).
        tabIndex={focusable ? 0 : undefined}
        className={cn(
          "min-h-0 flex-1 overflow-auto rounded-b-panel outline-none focus-visible:focus-ring",
          bodyClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}

/** A filter bar above a table: fields at the start, a count at the end. */
export function Toolbar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex shrink-0 flex-wrap items-end gap-x-3 gap-y-2", className)}>
      {children}
    </div>
  );
}

/** The class of a sticky table header inside a scrolling panel. */
export const STICKY_HEADER = "sticky top-0 z-10 bg-surface";
