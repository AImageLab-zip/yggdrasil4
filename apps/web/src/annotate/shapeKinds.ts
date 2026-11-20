/** The drawing tools' icons and names, as the toolbar and the task panel's tool section show them. */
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
import { defineMessages } from "react-intl";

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

/** The drawing tools' names, as the toolbar and the task panel's tool section name them. */
export const toolMessages = defineMessages({
  point: { id: "tasks.tool.point", defaultMessage: "Point tool" },
  box: { id: "tasks.tool.box", defaultMessage: "Box tool" },
  polygon: { id: "tasks.tool.polygon", defaultMessage: "Polygon tool" },
  line: { id: "tasks.tool.line", defaultMessage: "Line tool" },
  polyline: { id: "tasks.tool.polyline", defaultMessage: "Polyline tool" },
  angle: { id: "tasks.tool.angle", defaultMessage: "Angle tool" },
  cobb: { id: "tasks.tool.cobb", defaultMessage: "Cobb angle tool" },
  bidirectional: { id: "tasks.tool.bidirectional", defaultMessage: "Bidirectional tool" },
  ellipse: { id: "tasks.tool.ellipse", defaultMessage: "Ellipse tool" },
  freehand: { id: "tasks.tool.freehand", defaultMessage: "Freehand tool" },
  probe: { id: "tasks.tool.probe", defaultMessage: "Probe tool" },
  "oriented-box": { id: "tasks.tool.orientedBox", defaultMessage: "Oriented box tool" },
  "mesh-region": { id: "tasks.tool.meshRegion", defaultMessage: "Mesh region brush" },
  hole: { id: "tasks.tool.hole", defaultMessage: "Cut hole" },
});
