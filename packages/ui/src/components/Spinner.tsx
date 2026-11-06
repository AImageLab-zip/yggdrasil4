import { type CSSProperties, createContext, useContext, useSyncExternalStore } from "react";
import { cn, type GuideProps } from "../cn.ts";

/** Bytes read of what is being loaded. */
export interface LoadProgress {
  readonly loaded: number;
  readonly total: number;
}

/**
 * Where a load stands, for the spinners below it (a series' viewer: its bytes downloaded and
 * decrypted). `get` returns the same object until the progress changes; `describe` words it
 * ("12 of 40 MB"), so this package needs no catalog.
 */
export interface LoadProgressSource {
  subscribe(listener: () => void): () => void;
  get(): LoadProgress | undefined;
  describe(progress: LoadProgress): string;
}

/** Provided around a viewer whose bytes are counted; spinners inside show a determinate bar. */
export const LoadProgressContext = createContext<LoadProgressSource | null>(null);

export interface SpinnerProps extends GuideProps {
  /** What is loading, on screen under the tree and for screen readers. */
  label: string;
  className?: string;
  /** Shows the bytes of a `LoadProgressContext` above it (default); off where reads are partial. */
  showProgress?: boolean;
}

/** Wood: roots, trunk and branches, each drawn from where it starts (`pathLength` 1). */
const WOOD: readonly { d: string; delay: number; width: number }[] = [
  { d: "M32 50 Q27 54 20 57", delay: 0, width: 2 },
  { d: "M32 50 Q37 54 44 57", delay: 0, width: 2 },
  { d: "M32 50 L32 59", delay: 0, width: 2 },
  { d: "M32 50 L32 16", delay: 0.15, width: 3 },
  { d: "M32 40 Q26 36 19 31", delay: 0.45, width: 2 },
  { d: "M32 40 Q38 36 45 31", delay: 0.45, width: 2 },
  { d: "M32 30 Q27 26 23 20", delay: 0.65, width: 2 },
  { d: "M32 30 Q37 26 41 20", delay: 0.65, width: 2 },
];

/** Leaves at the branches' tips, lighting up from the lowest. */
const LEAVES: readonly { cx: number; cy: number; r: number; delay: number }[] = [
  { cx: 19, cy: 31, r: 4, delay: 0.2 },
  { cx: 45, cy: 31, r: 4, delay: 0.3 },
  { cx: 23, cy: 20, r: 3.5, delay: 0.4 },
  { cx: 41, cy: 20, r: 3.5, delay: 0.5 },
  { cx: 32, cy: 13, r: 4.5, delay: 0.6 },
];

const delayed = (seconds: number): CSSProperties => ({ animationDelay: `${seconds}s` });

/** The loading tree: still, and whole, with reduced motion. */
function GrowingTree() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden className="size-14 shrink-0" data-part="tree">
      <g fill="none" strokeLinecap="round" className="stroke-bark-500">
        {WOOD.map((part) => (
          <path
            key={part.d}
            d={part.d}
            pathLength={1}
            strokeWidth={part.width}
            className="animate-grow motion-reduce:animate-none"
            style={delayed(part.delay)}
          />
        ))}
      </g>
      <g className="fill-ash-500">
        {LEAVES.map((leaf) => (
          <circle
            key={`${leaf.cx}-${leaf.cy}`}
            cx={leaf.cx}
            cy={leaf.cy}
            r={leaf.r}
            className="origin-center animate-leaf [transform-box:fill-box] motion-reduce:animate-none"
            style={delayed(leaf.delay)}
          />
        ))}
      </g>
    </svg>
  );
}

/** The bytes loaded so far, as a thin bar with the same in words. */
function Bytes({ source, label }: { source: LoadProgressSource; label: string }) {
  const progress = useSyncExternalStore(source.subscribe, source.get);
  // Nothing until the first bytes arrive (the viewer's code may still be loading).
  if (!progress || progress.total <= 0 || progress.loaded <= 0) return null;
  const loaded = Math.min(progress.loaded, progress.total);
  const text = source.describe({ loaded, total: progress.total });
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={progress.total}
      aria-valuenow={loaded}
      aria-valuetext={text}
      className="flex w-48 max-w-full flex-col items-center gap-1"
      data-part="bytes"
    >
      <div className="h-1 w-full overflow-hidden rounded-full bg-bark-200">
        <div
          className="h-full rounded-full bg-ash-500 transition-[width] duration-200 motion-reduce:transition-none"
          style={{ width: `${(loaded / progress.total) * 100}%` }}
        />
      </div>
      <span aria-hidden className="max-w-[80vw] text-xs text-fg-muted tabular-nums">
        {text}
      </span>
    </div>
  );
}

/**
 * Something loading (a series downloading and decrypting into a viewer): a small tree that grows
 * and leafs (still with reduced motion), what is loading in words, and, inside a
 * `LoadProgressContext`, a determinate bar of the bytes read. The words are a polite live region;
 * the bar is a progressbar, so its changes are not read out on every step.
 */
export function Spinner({ label, className, showProgress = true, ...props }: SpinnerProps) {
  const source = useContext(LoadProgressContext);
  return (
    <div
      className={cn("flex flex-col items-center justify-center gap-2 p-2 text-center", className)}
      {...props}
    >
      <GrowingTree />
      <p role="status" aria-live="polite" className="max-w-full truncate text-xs text-fg-muted">
        {label}
      </p>
      {showProgress && source && <Bytes source={source} label={label} />}
    </div>
  );
}
