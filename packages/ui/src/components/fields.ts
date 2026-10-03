/** Classes shared by labelled form fields. */
export const fieldClasses = "flex flex-col gap-1";
export const labelClasses = "text-xs font-medium text-fg";
export const descriptionClasses = "text-xs text-fg-muted";
export const errorClasses = "text-xs text-error-fg";
export const inputClasses =
  "h-control w-full min-w-0 rounded-control border border-line-strong bg-surface px-control-x text-sm text-fg placeholder:text-fg-muted outline-none data-focused:focus-ring data-invalid:border-error data-disabled:opacity-50";

/** Classes for floating overlays: the only elements with a shadow. */
export const overlayClasses =
  "rounded-panel border border-line bg-surface text-fg shadow-overlay outline-none";
