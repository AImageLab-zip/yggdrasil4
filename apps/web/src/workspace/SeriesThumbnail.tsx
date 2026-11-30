import { useQuery } from "@tanstack/react-query";
import { PictureCanvas } from "../data/PictureCanvas.tsx";
import { seriesThumbnailQuery } from "../data/pictures.ts";

/**
 * A series' thumbnail in the worklist: decorative, since the series' name is beside it. A series
 * without one (volume files, meshes, pictures the command line uploaded) shows nothing: the same
 * empty box on every row said nothing either.
 */
export function SeriesThumbnail({ projectId, seriesId }: { projectId: string; seriesId: string }) {
  const { data } = useQuery(seriesThumbnailQuery(projectId, seriesId));
  if (!data) return null;
  return (
    <PictureCanvas
      picture={data}
      maxSide={128}
      className="size-6 shrink-0 rounded-sm border border-line bg-black object-contain"
      data-guide="worklist-thumbnail"
    />
  );
}

/** A series' thumbnail as the patient overview's tile shows it, large; nothing without one. */
export function SeriesTile({ projectId, seriesId }: { projectId: string; seriesId: string }) {
  const { data } = useQuery(seriesThumbnailQuery(projectId, seriesId));
  if (!data) return null;
  return (
    <PictureCanvas
      picture={data}
      maxSide={128}
      className="aspect-square w-full rounded-sm bg-black object-contain"
      data-guide="patient-overview-thumbnail"
    />
  );
}
