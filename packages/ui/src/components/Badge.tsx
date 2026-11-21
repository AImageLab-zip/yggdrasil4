import type { HTMLAttributes } from "react";
import { cn, type GuideProps } from "../cn.ts";

export type BadgeTone = "neutral" | "ash" | "ok" | "warn" | "error" | "info";

/**
 * The tinted tones mix their colour into the surface rather than over whatever lies behind: a
 * translucent tint on a hovered or striped row darkened the badge below 4.5:1 for its text.
 */
const tones: Record<BadgeTone, string> = {
  neutral: "border-line bg-subtle text-fg-muted",
  ash: "border-ash-200 bg-ash-50 text-ash-700",
  ok: "border-ok/40 bg-[color-mix(in_oklab,var(--color-ok)_10%,var(--color-surface))] text-ok-fg",
  warn: "border-warn/40 bg-[color-mix(in_oklab,var(--color-warn)_10%,var(--color-surface))] text-warn-fg",
  error:
    "border-error/40 bg-[color-mix(in_oklab,var(--color-error)_10%,var(--color-surface))] text-error-fg",
  info: "border-info/40 bg-[color-mix(in_oklab,var(--color-info)_10%,var(--color-surface))] text-info-fg",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, GuideProps {
  tone?: BadgeTone;
}

export function Badge({ tone = "neutral", className, ...props }: BadgeProps) {
  return (
    <span
      {...props}
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-control border px-1.5 text-xs font-medium whitespace-nowrap [&_svg]:size-3",
        tones[tone],
        className,
      )}
    />
  );
}
