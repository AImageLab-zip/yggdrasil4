/**
 * Gives the workspace its keys back after a pick in a list (the task switcher, the label picker):
 * the slices' arrows, the tools' keys and the number keys go to the workspace, not the control.
 */

/** Blurs the control that has the focus, once a closing list has restored it there. */
export function giveKeysBack(): void {
  setTimeout(() =>
    requestAnimationFrame(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }),
  );
}
