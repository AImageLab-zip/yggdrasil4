/** How an annotation's status reads and looks, wherever the panel shows it. */
import type { BadgeTone } from "@yggdrasil/ui";
import { defineMessages } from "react-intl";
import type { AnnotationStatus } from "./api.ts";

export const statusMessages = defineMessages<AnnotationStatus>({
  draft: { id: "annotate.status.draft", defaultMessage: "Draft" },
  submitted: { id: "annotate.status.submitted", defaultMessage: "Submitted" },
  accepted: { id: "annotate.status.accepted", defaultMessage: "Accepted" },
  rejected: { id: "annotate.status.rejected", defaultMessage: "Rejected" },
  proposal: { id: "annotate.status.proposal", defaultMessage: "Proposal" },
});

export const statusTones: Record<AnnotationStatus, BadgeTone> = {
  draft: "neutral",
  submitted: "info",
  accepted: "ok",
  rejected: "error",
  proposal: "ash",
};

/**
 * The status the reader's own annotation shows: only a reviewer's verdict. Whether it is saved
 * and submitted is the workspace's sync cloud's (spec §12), not a chip on each answer.
 */
export function reviewedStatus(
  status: AnnotationStatus | undefined,
): "accepted" | "rejected" | undefined {
  return status === "accepted" || status === "rejected" ? status : undefined;
}
