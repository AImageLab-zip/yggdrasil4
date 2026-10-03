import type { SVGProps } from "react";
import { cn, type GuideProps } from "../cn.ts";

export interface LogoProps extends Omit<SVGProps<SVGSVGElement>, "children">, GuideProps {
  /** Rendered size in px. The mark is drawn on a 24-unit grid and reads down to 16 px. */
  size?: number;
  /** Accessible name. Without one, the mark is decorative. */
  title?: string;
}

/**
 * The Yggdrasil mark (spec §17): a node-graph tree. A root node, a trunk, a junction node, three
 * branches ending in nodes (the contributing labs) and two short roots (the shared foundation).
 * Keep it in sync with `docs/brand/logo.svg`.
 */
export function Logo({ size = 24, title, className, ...props }: LogoProps) {
  return (
    <svg
      {...props}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={cn("shrink-0 text-ash-600", className)}
    >
      <g stroke="currentColor" strokeWidth={2} strokeLinecap="round">
        <path d="M12 17.5V11M12 11 4.5 5.5M12 11V3.5M12 11l7.5-5.5M12 17.5 8.5 21M12 17.5l3.5 3.5" />
      </g>
      <g fill="currentColor">
        <circle cx={4.5} cy={5.5} r={2.25} />
        <circle cx={12} cy={3.5} r={2.25} />
        <circle cx={19.5} cy={5.5} r={2.25} />
        <circle cx={12} cy={11} r={1.75} />
        <circle cx={12} cy={17.5} r={2.25} />
      </g>
    </svg>
  );
}

export type LockupSize = "sm" | "md" | "lg";

const lockupSizes: Record<LockupSize, { mark: number; name: string; by: string }> = {
  sm: { mark: 16, name: "text-sm", by: "text-xs" },
  md: { mark: 24, name: "text-base", by: "text-xs" },
  lg: { mark: 32, name: "text-xl", by: "text-sm" },
};

export interface LockupProps extends GuideProps {
  size?: LockupSize;
  className?: string;
}

/**
 * The endorsed lockup "Yggdrasil by AImageLab" (spec §17). It is a brand mark, so its text is fixed
 * rather than translated.
 */
export function Lockup({ size = "md", className, ...props }: LockupProps) {
  const s = lockupSizes[size];
  return (
    <span {...props} className={cn("inline-flex items-center gap-2", className)}>
      <Logo size={s.mark} />
      <span className="inline-flex items-baseline gap-1.5">
        <span className={cn("font-semibold text-fg", s.name)}>Yggdrasil</span>
        <span className={cn("text-fg-muted", s.by)}>by AImageLab</span>
      </span>
    </span>
  );
}
