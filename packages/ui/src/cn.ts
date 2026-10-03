import { type ClassNameOrFunction, composeRenderProps } from "react-aria-components";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge the token scales that Tailwind's defaults do not have.
const merge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ["control", "panel"],
      shadow: ["overlay"],
      spacing: ["control", "control-x"],
    },
  },
});

/** Joins class lists; later classes win conflicts, so a caller's `className` goes last. */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return merge(...classes);
}

/** Merges a React Aria `className` (string or render-prop function) after the component's classes. */
export function withClassName<T>(
  className: ClassNameOrFunction<T> | undefined,
  classes: string,
): ClassNameOrFunction<T> {
  return composeRenderProps(className, (callerClassName) => cn(classes, callerClassName));
}

/** Stable anchor for in-page guides and tests (`docs/architecture.md` §10). */
export interface GuideProps {
  "data-guide"?: string;
}
