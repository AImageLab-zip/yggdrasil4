import { useQuery } from "@tanstack/react-query";
import { PictureCanvas } from "../data/PictureCanvas.tsx";
import { seriesThumbnailQuery } from "../data/pictures.ts";

/**
 * A series' thumbnail in the worklist: decorative, since the series' name is beside it.
 * Nothing shows for a series without one (volume files, videos, uploads that predate thumbnails).
 */
export function SeriesThumbnail({ projectId, seriesId }: { projectId: string; seriesId: string }) {
  const { data } = useQuery(seriesThumbnailQuery(projectId, seriesId));
  if (!data) return null;
  return (
    <PictureCanvas
      picture={data}
      maxSide={128}
      className="size-8 shrink-0 rounded-sm border border-line bg-black object-contain"
      data-guide="worklist-thumbnail"
    />
  );
}
