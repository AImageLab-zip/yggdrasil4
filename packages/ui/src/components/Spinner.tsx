import { LoaderCircle } from "lucide-react";
import { cn, type GuideProps } from "../cn.ts";

export interface SpinnerProps extends GuideProps {
  /** What is loading, for screen readers: the ring says it on screen. */
  label: string;
  className?: string;
}

/**
 * Something loading (a series downloading and decrypting into a viewer): a turning ring, still
 * with reduced motion, whose words are for screen readers only.
 */
export function Spinner({ label, className, ...props }: SpinnerProps) {
  return (
    <div role="status" className={cn("flex items-center justify-center", className)} {...props}>
      <LoaderCircle
        aria-hidden
        className="size-8 animate-spin text-fg-muted motion-reduce:animate-none"
      />
      <span className="sr-only">{label}</span>
    </div>
  );
}
