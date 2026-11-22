import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { rowActionKey } from "./RequestPage.tsx";

afterEach(cleanup);

it("presses a request row's action from its key", () => {
  const decline = vi.fn();
  const approve = vi.fn();
  render(
    <div onKeyDownCapture={rowActionKey}>
      {/* biome-ignore lint/a11y/useSemanticElements: a grid row stand-in */}
      <div role="row" tabIndex={-1} data-testid="row">
        <button type="button" data-guide="console-row-decline" onClick={decline}>
          Decline
        </button>
        <button type="button" data-guide="console-row-approve" onClick={approve}>
          Approve
        </button>
      </div>
    </div>,
  );
  const row = screen.getByTestId("row");
  fireEvent.keyDown(row, { key: "d" });
  expect(decline).toHaveBeenCalledOnce();
  fireEvent.keyDown(row, { key: "A" });
  expect(approve).toHaveBeenCalledOnce();
  // Not with a modifier, and not from the buttons themselves.
  fireEvent.keyDown(row, { key: "d", ctrlKey: true });
  fireEvent.keyDown(screen.getByText("Decline"), { key: "d" });
  expect(decline).toHaveBeenCalledOnce();
});
