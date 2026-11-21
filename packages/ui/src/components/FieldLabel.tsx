import { Label } from "react-aria-components";
import { labelClasses } from "./fields.ts";

/** A field label; required fields get a marker that screen readers skip (they hear `aria-required`). */
export function FieldLabel({
  label,
  required,
  id,
  hidden = false,
}: {
  label: string;
  required?: boolean;
  id?: string;
  /** Read by screen readers only: a table's column header names the field on screen. */
  hidden?: boolean;
}) {
  const className = hidden ? "sr-only" : labelClasses;
  const content = (
    <>
      {label}
      {required && (
        <span aria-hidden className="ms-0.5 text-error-fg">
          *
        </span>
      )}
    </>
  );
  // Outside a React Aria field (a toggle button group) the label is a plain element named by id.
  return id ? (
    <span id={id} className={className}>
      {content}
    </span>
  ) : (
    <Label className={className}>{content}</Label>
  );
}
