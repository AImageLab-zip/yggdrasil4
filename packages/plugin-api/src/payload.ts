import {
  type AnnotationPayload,
  type ErrorObject,
  type Geometry2D,
  type Geometry3D,
  type VertexSet,
  validate,
} from "@yggdrasil/specs";
import type { AnnotationTypePlugin, PayloadProblem } from "./annotation-type.ts";

export type PayloadResult<Body> =
  | { ok: true; value: AnnotationPayload & { body: Body } }
  | { ok: false; problems: PayloadProblem[] };

/**
 * Checks a decrypted annotation payload against the annotation rules of `specs/README.md`:
 * the body schema and the type's config-dependent checks (rule 1), the selector the type allows
 * (rule 2) and well-formed geometry (rule 3). `config` is the task's config at the manifest version
 * the envelope's task ref names; an invalid config is a programming error and throws.
 */
export function validatePayload<Body, Config>(
  type: AnnotationTypePlugin<Body, Config>,
  payload: unknown,
  config: unknown,
): PayloadResult<Body> {
  const checkedConfig = type.config.validate(config ?? {});
  if (!checkedConfig.ok) throw new Error(`invalid ${type.id} task config`);
  const checked = validate("urn:ygg:schema:annotation:payload:1", payload);
  if (!checked.ok) return { ok: false, problems: schemaProblems(checked.errors) };
  const { selector } = checked.value;
  const problems: PayloadProblem[] = [];

  const body = type.body.validate(checked.value.body);
  if (!body.ok) problems.push(...schemaProblems(body.errors, "/body"));
  else if (type.validate) {
    for (const problem of type.validate(body.value, checkedConfig.value)) {
      problems.push({ ...problem, pointer: `/body${problem.pointer}` });
    }
  }

  const rule = type.selector;
  if (!selector) {
    if (rule.required) problems.push({ pointer: "", code: "selector-required" });
  } else {
    if (rule.spaces && !rule.spaces.includes(selector.space)) {
      problems.push({ pointer: "/selector/space", code: "selector-space" });
    }
    const geometry = selector.geometry;
    if (geometry?.type !== rule.geometry) {
      problems.push({
        pointer: geometry ? "/selector/geometry/type" : "/selector",
        code: "selector-geometry",
      });
    }
    if (geometry) {
      problems.push(...geometryProblems(geometry, "/selector/geometry"));
      for (const problem of type.shape?.checkGeometry?.(geometry) ?? []) {
        problems.push({ ...problem, pointer: `/selector/geometry${problem.pointer}` });
      }
    }
  }

  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, value: checked.value as AnnotationPayload & { body: Body } };
}

function schemaProblems(errors: readonly ErrorObject[], prefix = ""): PayloadProblem[] {
  return errors.map((error) => ({
    pointer: prefix + error.instancePath,
    code: "schema",
    detail: `${error.keyword}: ${error.message ?? ""}`,
  }));
}

/**
 * Rule 3: boxes run from `min` to `max`, polygon rings are closed and 3D polygons planar; an
 * ellipse's or oriented box's axes are perpendicular and not zero, and a 3D ellipse is flat; a
 * mesh's vertex set lists its indices in ascending order without repeats.
 */
export function geometryProblems(
  geometry: Geometry2D | Geometry3D | VertexSet,
  pointer = "",
): PayloadProblem[] {
  const problems: PayloadProblem[] = [];
  if (geometry.type === "VertexSet") {
    const { indices } = geometry;
    for (let i = 1; i < indices.length; i++) {
      if ((indices[i] as number) <= (indices[i - 1] as number)) {
        problems.push({ pointer: `${pointer}/indices/${i}`, code: "indices-unordered" });
        break;
      }
    }
  } else if (geometry.type === "Box") {
    geometry.min.forEach((low, axis) => {
      if (low > (geometry.max[axis] ?? Number.NaN)) {
        problems.push({ pointer: `${pointer}/max/${axis}`, code: "box-inverted" });
      }
    });
  } else if (geometry.type === "Polygon") {
    const rings: readonly (readonly number[])[][] = geometry.coordinates;
    rings.forEach((ring, index) => {
      const first = ring[0] ?? [];
      const last = ring[ring.length - 1] ?? [];
      if (first.length !== last.length || first.some((value, axis) => value !== last[axis])) {
        problems.push({ pointer: `${pointer}/coordinates/${index}`, code: "ring-open" });
      }
    });
    if (rings[0]?.[0]?.length === 3 && !planar(rings.flat())) {
      problems.push({ pointer: `${pointer}/coordinates`, code: "polygon-not-planar" });
    }
  } else if (geometry.type === "Ellipse" || geometry.type === "OrientedBox") {
    const axes: readonly (readonly number[])[] = geometry.axes;
    const vectors = axes.map((axis) => minus(axis, []));
    if (vectors.some((axis) => norm(axis) === 0)) {
      problems.push({ pointer: `${pointer}/axes`, code: "axis-zero" });
    } else {
      for (let i = 0; i < vectors.length; i++) {
        for (let j = i + 1; j < vectors.length; j++) {
          const a = vectors[i] as Vector;
          const b = vectors[j] as Vector;
          if (Math.abs(dot(a, b)) > 1e-6 * norm(a) * norm(b)) {
            problems.push({ pointer: `${pointer}/axes/${j}`, code: "axes-not-perpendicular" });
          }
        }
      }
    }
  }
  return problems;
}

type Vector = readonly [number, number, number];

const minus = (p: readonly number[], q: readonly number[]): Vector => [
  (p[0] ?? 0) - (q[0] ?? 0),
  (p[1] ?? 0) - (q[1] ?? 0),
  (p[2] ?? 0) - (q[2] ?? 0),
];
const cross = ([a, b, c]: Vector, [x, y, z]: Vector): Vector => [
  b * z - c * y,
  c * x - a * z,
  a * y - b * x,
];
const dot = ([a, b, c]: Vector, [x, y, z]: Vector) => a * x + b * y + c * z;
const norm = (v: Vector) => Math.hypot(...v);

/** All points lie in one plane, within a tolerance relative to their extent. */
function planar(points: readonly (readonly number[])[]): boolean {
  const origin = points[0] ?? [];
  // Span the plane with the point farthest from the origin and the point farthest from that line.
  let axis: Vector = [0, 0, 0];
  for (const point of points) {
    const v = minus(point, origin);
    if (norm(v) > norm(axis)) axis = v;
  }
  let normal: Vector = [0, 0, 0];
  for (const point of points) {
    const n = cross(axis, minus(point, origin));
    if (norm(n) > norm(normal)) normal = n;
  }
  const extent = norm(axis);
  // Collinear points lie in every plane through their line.
  if (norm(normal) <= 1e-12 * extent * extent) return true;
  const tolerance = 1e-6 * Math.max(1, extent) * norm(normal);
  return points.every((point) => Math.abs(dot(normal, minus(point, origin))) <= tolerance);
}
