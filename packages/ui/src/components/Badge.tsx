import type { HTMLAttributes } from "react";
import { cn, type GuideProps } from "../cn.ts";

export type BadgeTone = "neutral" | "ash" | "ok" | "warn" | "error" | "info";

const tones: Record<BadgeTone, string> = {
  neutral: "border-line bg-subtle text-fg-muted",
  ash: "border-ash-200 bg-ash-50 text-ash-700",
  ok: "border-ok/40 bg-ok/10 text-ok-fg",
  warn: "border-warn/40 bg-warn/10 text-warn-fg",
  error: "border-error/40 bg-error/10 text-error-fg",
  info: "border-info/40 bg-info/10 text-info-fg",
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
