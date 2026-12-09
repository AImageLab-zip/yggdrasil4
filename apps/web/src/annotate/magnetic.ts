/**
 * "Magnetic" (spec §12): whether a stroke redrawing a stretch of the selected polygon follows the
 * image's strongest nearby edge (`ShapeLayer.magnetic`). The reader's choice, remembered on the
 * device like the workspace's other toggles; on until they turn it off.
 */
import { useSyncExternalStore } from "react";

const KEY = "ygg-polygon-magnetic";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

let choice = read();

export function magneticRedraw(): boolean {
  return choice;
}

export function setMagneticRedraw(next: boolean): void {
  if (next === choice) return;
  choice = next;
  try {
    localStorage.setItem(KEY, next ? "on" : "off");
  } catch {
    // Storage refused (a private window): the choice lasts for this page's life.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The reader's choice, kept current. */
export function useMagneticRedraw(): boolean {
  return useSyncExternalStore(subscribe, magneticRedraw, magneticRedraw);
}
