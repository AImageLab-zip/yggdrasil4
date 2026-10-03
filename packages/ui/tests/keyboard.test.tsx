import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import {
  Button,
  Dialog,
  DialogTrigger,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  Select,
  SelectItem,
  TextField,
} from "../src/index.ts";

describe("Menu keyboard", () => {
  test("opens with Enter, moves with arrows, runs an item, restores focus", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(
      <MenuTrigger>
        <Button>Actions</Button>
        <Menu onAction={onAction}>
          <MenuItem id="rename">Rename</MenuItem>
          <MenuItem id="archive">Archive</MenuItem>
          <MenuItem id="delete">Delete</MenuItem>
        </Menu>
      </MenuTrigger>,
    );
    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.tab();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Rename" }));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Archive" }));
    await user.keyboard("{Enter}");
    expect(onAction.mock.calls[0]?.[0]).toBe("archive");
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test("closes with Escape", async () => {
    const user = userEvent.setup();
    render(
      <MenuTrigger>
        <Button>Actions</Button>
        <Menu>
          <MenuItem id="rename">Rename</MenuItem>
        </Menu>
      </MenuTrigger>,
    );
    await user.tab();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menu")).toBeDefined();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Actions" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe("Select keyboard", () => {
  test("opens with ArrowDown, selects with Enter and shows the value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Select label="Modality" placeholder="Choose" onChange={onChange}>
        <SelectItem id="ct">CT</SelectItem>
        <SelectItem id="mr">MR</SelectItem>
        <SelectItem id="pet">PET</SelectItem>
      </Select>,
    );
    await user.tab();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("listbox")).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole("option", { name: "CT" }));
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("mr");
    expect(screen.queryByRole("listbox")).toBeNull();
    const trigger = screen.getByRole("button", { name: /Modality/ });
    expect(trigger.textContent).toContain("MR");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test("closes with Escape without changing the value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Select label="Modality" placeholder="Choose" onChange={onChange}>
        <SelectItem id="ct">CT</SelectItem>
      </Select>,
    );
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("listbox")).toBeDefined();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Dialog keyboard", () => {
  test("moves focus in, traps Tab, closes with Escape and restores focus", async () => {
    const user = userEvent.setup();
    render(
      <DialogTrigger>
        <Button>Rename</Button>
        <Modal isDismissable>
          <Dialog title="Rename project">
            {({ close }) => (
              <>
                <TextField label="Name" autoFocus />
                <Button onPress={close}>Cancel</Button>
              </>
            )}
          </Dialog>
        </Modal>
      </DialogTrigger>,
    );
    const trigger = screen.getByRole("button", { name: "Rename" });
    await user.tab();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Rename project" });
    const name = screen.getByRole("textbox", { name: "Name" });
    expect(document.activeElement).toBe(name);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await user.tab();
    expect(document.activeElement).toBe(name);
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
