/** The drawing tools' icons, as the toolbar and the task panel's tool section draw them. */
import type { ShapeKind } from "@yggdrasil/plugin-api";
import {
  Brush,
  Crosshair,
  Ellipse,
  type LucideIcon,
  MapPin,
  PencilLine,
  Pentagon,
  Radius,
  RectangleHorizontal,
  RulerDimensionLine,
  Slash,
  Square,
  TriangleRight,
  Waypoints,
} from "lucide-react";

export const SHAPE_KIND_ICONS: Record<ShapeKind, LucideIcon> = {
  point: MapPin,
  box: Square,
  polygon: Pentagon,
  line: Slash,
  polyline: Waypoints,
  angle: TriangleRight,
  cobb: Radius,
  bidirectional: RulerDimensionLine,
  ellipse: Ellipse,
  freehand: PencilLine,
  probe: Crosshair,
  "oriented-box": RectangleHorizontal,
  "mesh-region": Brush,
};
