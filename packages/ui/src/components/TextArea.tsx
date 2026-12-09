import { useLayoutEffect, useRef } from "react";
import {
  FieldError,
  TextArea as RACTextArea,
  TextField as RACTextField,
  type TextFieldProps as RACTextFieldProps,
  Text,
  type ValidationResult,
} from "react-aria-components";
import { cn, type GuideProps, withClassName } from "../cn.ts";
import { FieldLabel } from "./FieldLabel.tsx";
import { descriptionClasses, errorClasses, fieldClasses, inputClasses } from "./fields.ts";

export interface TextAreaProps extends Omit<RACTextFieldProps, "children">, GuideProps {
  label: string;
  description?: string;
  errorMessage?: string | ((validation: ValidationResult) => string);
  placeholder?: string;
  rows?: number;
  /**
   * Grows with its text instead of scrolling (a report): at least `rows` lines tall, no inner
   * scroll bar and no resize handle; the page or panel around it scrolls instead.
   */
  autoGrow?: boolean;
}

/** Fits a text area's height to its content: no inner scroll bar. */
function fitHeight(area: HTMLTextAreaElement): void {
  area.style.height = "auto";
  // The border is outside the scroll height: a box-sizing border-box area needs it added.
  const style = area.ownerDocument.defaultView?.getComputedStyle(area);
  const borders = style
    ? Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.borderBottomWidth)
    : 0;
  area.style.height = `${area.scrollHeight + (Number.isFinite(borders) ? borders : 0)}px`;
}

/** A multi-line text field. */
export function TextArea({
  label,
  description,
  errorMessage,
  placeholder,
  rows = 3,
  autoGrow = false,
  className,
  ...props
}: TextAreaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // The text changes by typing and from outside (dictation inserting it): fit after each.
  useLayoutEffect(() => {
    if (autoGrow && ref.current) fitHeight(ref.current);
  }, [autoGrow, props.value]);
  // A narrower panel wraps the text onto more lines.
  useLayoutEffect(() => {
    const area = ref.current;
    if (!autoGrow || !area || typeof ResizeObserver === "undefined") return;
    let width = area.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (area.clientWidth === width) return;
      width = area.clientWidth;
      // On the next frame: resizing inside the observer's callback loops it ("ResizeObserver loop
      // completed with undelivered notifications").
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitHeight(area));
    });
    observer.observe(area);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [autoGrow]);
  return (
    <RACTextField {...props} className={withClassName(className, fieldClasses)}>
      <FieldLabel label={label} required={props.isRequired} />
      <RACTextArea
        ref={ref}
        placeholder={placeholder}
        rows={rows}
        onInput={autoGrow ? (event) => fitHeight(event.currentTarget) : undefined}
        className={cn(
          inputClasses,
          "h-auto min-h-control py-1.5",
          autoGrow ? "resize-none overflow-y-hidden" : "resize-y",
        )}
        data-auto-grow={autoGrow || undefined}
      />
      {description && (
        <Text slot="description" className={descriptionClasses}>
          {description}
        </Text>
      )}
      <FieldError className={errorClasses}>{errorMessage}</FieldError>
    </RACTextField>
  );
}
