import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { mesh } from "../src/index.ts";

it("registers as ygg.mesh@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(mesh);
  expect(registry.modality("ygg.mesh@1")).toBe(mesh);
});

it("accepts only formats of its descriptor", () => {
  const formats = mesh.descriptor.formats.map(({ id }) => id);
  expect(mesh.accept?.map(({ format }) => format)).toEqual(formats);
});

it("takes STL and OBJ by name and PLY by its magic line", () => {
  const probe = (name: string, head: string) => ({
    name,
    size: 100,
    head: new TextEncoder().encode(head),
  });
  const [stl, ply, obj] = mesh.accept ?? [];
  expect(stl?.matches(probe("upper.STL", "\0\0\0"))).toBe(true);
  expect(stl?.matches(probe("upper.ply", "ply\n"))).toBe(false);
  expect(ply?.matches(probe("scan.bin", "ply\nformat ascii 1.0\n"))).toBe(true);
  expect(ply?.matches(probe("scan.ply", "PLY?"))).toBe(false);
  expect(obj?.matches(probe("face.obj", "# OBJ"))).toBe(true);
});

it("places annotations on the mesh and shows it in the mesh viewer", () => {
  expect(mesh.descriptor.coordinateSpaces).toEqual(["mesh"]);
  expect(Object.keys(mesh.viewers ?? {})).toEqual(["mesh"]);
});
