import { X } from "lucide-react";
import {
  Button as RACButton,
  UNSTABLE_Toast as RACToast,
  UNSTABLE_ToastContent as RACToastContent,
  UNSTABLE_ToastQueue as RACToastQueue,
  UNSTABLE_ToastRegion as RACToastRegion,
  Text,
} from "react-aria-components";
import { cn } from "../cn.ts";
import { buttonClasses } from "./Button.tsx";
import { overlayClasses } from "./fields.ts";

export type ToastTone = "neutral" | "ok" | "warn" | "error" | "info";

export interface ToastContent {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** One action, such as Undo: pressing it runs it and closes the toast. */
  action?: { label: string; onAction: () => void };
}

/** The toasts an app shows: create one queue, render one `ToastRegion` for it, and `add` to it. */
export class ToastQueue extends RACToastQueue<ToastContent> {}

const toneClasses: Record<ToastTone, string> = {
  neutral: "border-s-line-strong",
  ok: "border-s-ok",
  warn: "border-s-warn",
  error: "border-s-error",
  info: "border-s-info",
};

export interface ToastRegionProps {
  queue: ToastQueue;
  className?: string;
}

export function ToastRegion({ queue, className }: ToastRegionProps) {
  return (
    <RACToastRegion
      queue={queue}
      className={cn("fixed bottom-4 end-4 z-50 flex flex-col gap-2 outline-none", className)}
    >
      {({ toast }) => (
        <RACToast
          toast={toast}
          className={cn(
            overlayClasses,
            "flex w-80 items-start gap-3 border-s-4 p-3 data-focus-visible:focus-ring",
            toneClasses[toast.content.tone ?? "neutral"],
          )}
        >
          <RACToastContent className="flex min-w-0 flex-1 flex-col gap-0.5">
            <Text slot="title" className="text-sm font-medium text-fg">
              {toast.content.title}
            </Text>
            {toast.content.description && (
              <Text slot="description" className="text-xs text-fg-muted">
                {toast.content.description}
              </Text>
            )}
          </RACToastContent>
          {toast.content.action && (
            <RACButton
              className={cn(buttonClasses("secondary"), "-my-1 h-7 px-2 text-xs")}
              onPress={() => {
                toast.content.action?.onAction();
                queue.close(toast.key);
              }}
            >
              {toast.content.action.label}
            </RACButton>
          )}
          {/* The close button's accessible name comes from React Aria's own catalogs. */}
          <RACButton slot="close" className={cn(buttonClasses("ghost", true), "-my-1 -me-1")}>
            <X aria-hidden />
          </RACButton>
        </RACToast>
      )}
    </RACToastRegion>
  );
}
