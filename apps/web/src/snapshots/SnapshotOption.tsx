/** A sealed snapshot as a choice in a list: its decrypted name and when it was sealed. */
import { useQuery } from "@tanstack/react-query";
import { defineMessage, useIntl } from "react-intl";
import type { Project } from "../projects/data.ts";
import { notesQuery, type SnapshotRow } from "./api.ts";

const snapshotOption = defineMessage<{ name: string; when: string }>({
  id: "export.new.snapshotOption",
  defaultMessage: "Snapshot {name} ({when})",
});

export function SnapshotOption({ project, row }: { project: Project; row: SnapshotRow }) {
  const intl = useIntl();
  const notes = useQuery(notesQuery(project.id, row));
  return (
    <>
      {intl.formatMessage(snapshotOption, {
        name: notes.data?.name ?? row.id.slice(0, 8),
        when: intl.formatDate(row.sealed ?? row.created, { dateStyle: "medium" }),
      })}
    </>
  );
}
