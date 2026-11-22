import { useQuery } from "@tanstack/react-query";
import { Image as ImageIcon } from "lucide-react";
import { PictureCanvas } from "../data/PictureCanvas.tsx";
import { seriesThumbnailQuery } from "../data/pictures.ts";

/**
 * A series' thumbnail in the worklist: decorative, since the series' name is beside it. A series
 * without one (volume files, videos, uploads that predate thumbnails) gets an empty box of the
 * same size, so every name in the list starts at the same place.
 */
export function SeriesThumbnail({ projectId, seriesId }: { projectId: string; seriesId: string }) {
  const { data } = useQuery(seriesThumbnailQuery(projectId, seriesId));
  if (!data) {
    return (
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-line text-fg-muted/60"
      >
        <ImageIcon className="size-3" />
      </span>
    );
  }
  return (
    <PictureCanvas
      picture={data}
      maxSide={128}
      className="size-6 shrink-0 rounded-sm border border-line bg-black object-contain"
      data-guide="worklist-thumbnail"
    />
  );
}
