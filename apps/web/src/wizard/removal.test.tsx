import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "react-intl";
import { describe, expect, it, vi } from "vitest";
import { messages } from "../i18n/index.ts";
import { toasts } from "../toasts.ts";
import { RemovalUndo, useUndoableRemoval } from "./removal.tsx";

describe("undoable removals", () => {
  it("removes at once and offers Undo with the draft from before", () => {
    const setText = vi.fn();
    const add = vi.spyOn(toasts, "add");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <IntlProvider locale="en" messages={messages}>
        <RemovalUndo text="before" setText={setText}>
          {children}
        </RemovalUndo>
      </IntlProvider>
    );
    const { result } = renderHook(() => useUndoableRemoval(), { wrapper });
    const remove = vi.fn();
    result.current("Finding", remove);
    expect(remove).toHaveBeenCalledOnce();
    const toast = add.mock.calls[0]?.[0];
    expect(toast?.title).toBe("Finding removed");
    toast?.action?.onAction();
    expect(setText).toHaveBeenCalledWith("before");
  });
});
