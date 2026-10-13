import { useEffect, useRef, useState } from "react";
import { drawPicture, type Picture } from "./pictures.ts";

export interface PictureCanvasProps {
  readonly picture: Picture;
  /** The longest side drawn, in canvas pixels. */
  readonly maxSide?: number;
  /** The picture's text alternative; without one the canvas is decorative. */
  readonly label?: string;
  readonly className?: string;
  readonly "data-guide"?: string;
}

/**
 * A decrypted picture drawn on a canvas (`drawPicture`). `data-state` is `drawn` once it shows,
 * `failed` when this browser cannot decode it.
 */
export function PictureCanvas({
  picture,
  maxSide,
  label,
  className,
  "data-guide": guide,
}: PictureCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"drawing" | "drawn" | "failed">("drawing");
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let live = true;
    setState("drawing");
    drawPicture(canvas, picture, maxSide).then(
      () => live && setState("drawn"),
      () => live && setState("failed"),
    );
    return () => {
      live = false;
    };
  }, [picture, maxSide]);
  return (
    <canvas
      ref={ref}
      className={className}
      data-state={state}
      data-guide={guide}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    />
  );
}
