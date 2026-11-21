import type { ReactNode } from "react";
import { cn, type GuideProps } from "../cn.ts";

export interface StatProps extends GuideProps {
  /** What is counted. */
  label: ReactNode;
  /** The number, formatted. */
  value: ReactNode;
  /** One line under the number. */
  detail?: ReactNode;
  /** `warn` colours the number when it needs attention (say so in `detail` too). */
  tone?: "warn";
  className?: string;
  /**
   * Renders the tile as a link (the page the number comes from): receives the tile's classes and
   * content, and returns the router's link with them.
   */
  link?: (props: { className: string; children: ReactNode }) => ReactNode;
}

const frame =
  "flex min-w-0 flex-col gap-0.5 rounded-panel border border-line bg-surface px-3 py-2.5";

/** A headline number with its label: one size everywhere (overview, statistics, console). */
export function Stat({ label, value, detail, tone, className, link, ...props }: StatProps) {
  const children = (
    <>
      <span className="wrap-break-word text-xs text-fg-muted">{label}</span>
      <span
        className={cn(
          "wrap-break-word text-xl font-semibold tabular-nums",
          tone === "warn" && "text-warn-fg",
        )}
      >
        {value}
      </span>
      {detail && <span className="wrap-break-word text-xs text-fg-muted">{detail}</span>}
    </>
  );
  if (link) {
    return link({
      className: cn(
        frame,
        "outline-none transition-colors hover:border-line-strong hover:bg-subtle focus-visible:focus-ring",
        className,
      ),
      children,
    });
  }
  return (
    <div {...props} className={cn(frame, className)}>
      {children}
    </div>
  );
}
