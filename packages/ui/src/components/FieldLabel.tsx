import { Label } from "react-aria-components";
import { labelClasses } from "./fields.ts";

/** A field label; required fields get a marker that screen readers skip (they hear `aria-required`). */
export function FieldLabel({
  label,
  required,
  id,
}: {
  label: string;
  required?: boolean;
  id?: string;
}) {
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
    <span id={id} className={labelClasses}>
      {content}
    </span>
  ) : (
    <Label className={labelClasses}>{content}</Label>
  );
}
