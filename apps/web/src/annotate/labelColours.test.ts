import { beforeEach, expect, it } from "vitest";
import { labelColours, setLabelColour, withColours } from "./labelColours.ts";

const labels = [
  { id: "nodule", name: "Nodule", color: "#E5484D" },
  { id: "vessel", name: "Vessel", color: "#0091FF" },
];

beforeEach(() => {
  localStorage.clear();
  setLabelColour("p", "t", "nodule", undefined);
});

it("keeps a chosen colour per project, task and label, and goes back to the manifest's", () => {
  setLabelColour("p", "seg", "nodule", "#30a46c");
  expect(labelColours("p")).toEqual({ seg: { nodule: "#30A46C" } });
  expect(labelColours("q")).toEqual({});
  // The same object until the colours change, as `useSyncExternalStore` needs.
  expect(labelColours("p")).toBe(labelColours("p"));
  expect(withColours(labels, labelColours("p").seg)).toEqual([
    { id: "nodule", name: "Nodule", color: "#30A46C" },
    labels[1],
  ]);
  setLabelColour("p", "seg", "nodule", undefined);
  expect(labelColours("p")).toEqual({});
  expect(localStorage.getItem("ygg-label-colours")).toBe("{}");
  expect(withColours(labels, labelColours("p").seg)).toBe(labels);
});

it("ignores what is not a colour", () => {
  localStorage.setItem(
    "ygg-label-colours",
    JSON.stringify({ p: { seg: { nodule: "red", vessel: "#12A594" }, other: null } }),
  );
  setLabelColour("q", "t", "x", undefined);
  expect(labelColours("p")).toEqual({ seg: { vessel: "#12A594" } });
});
