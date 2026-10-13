import { useQuery } from "@tanstack/react-query";
import { defineMessages, FormattedMessage } from "react-intl";
import { PictureCanvas } from "../data/PictureCanvas.tsx";
import { exampleImageQuery } from "../data/pictures.ts";

const messages = defineMessages({
  loading: { id: "guidelines.exampleLoading", defaultMessage: "Decrypting the example…" },
  unavailable: { id: "guidelines.exampleUnavailable", defaultMessage: "Example unavailable" },
});

/** An example image of a guideline card (WP-94), decrypted and drawn in page memory. */
export function ExampleImage({
  projectId,
  assetId,
  label,
}: {
  projectId: string;
  assetId: string;
  /** The image's text alternative. */
  label: string;
}) {
  const { data, isPending } = useQuery(exampleImageQuery(projectId, assetId));
  if (isPending) {
    return (
      <span className="block p-1 text-xs text-fg-muted" data-guide="guideline-example-loading">
        <FormattedMessage {...messages.loading} />
      </span>
    );
  }
  if (!data) {
    return (
      <span className="block p-1 text-xs text-fg-muted" data-guide="guideline-example-unavailable">
        <FormattedMessage {...messages.unavailable} />
      </span>
    );
  }
  return (
    <PictureCanvas
      picture={data}
      maxSide={512}
      label={label}
      className="block max-h-40 max-w-full rounded-control border border-line bg-black"
      data-guide="guideline-example"
    />
  );
}
