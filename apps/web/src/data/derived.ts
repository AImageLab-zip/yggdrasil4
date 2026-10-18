/**
 * Derived series (spec §10, architecture §39): series a processor wrote next to their source.
 * Their rows carry the processor's signature over their metadata; `writtenByOf` hands it to the
 * crypto worker with what the metadata's `derivedFrom` must repeat, so a row opens only once both
 * check (`openRows`).
 */
import type { RowWriter } from "../crypto/data.ts";

/** The listed columns of a series or asset row that say a processor wrote it. */
interface WrittenColumns {
  readonly derivedFrom?: string | null;
  readonly job?: string | null;
  readonly processor?: string | null;
  readonly signature?: string | null;
  readonly statementHash?: string | null;
  readonly metaSignature?: string | null;
}

/**
 * Who the server says wrote `row`'s metadata: a derived series' processor, with its source and
 * job; an asset of a derived series' signature over its metadata. Null for members' rows.
 */
export function writtenByOf(row: object): RowWriter | null {
  const columns = row as WrittenColumns;
  if (columns.derivedFrom) {
    return {
      processor: columns.processor ?? null,
      signature: columns.signature ?? "",
      statementHash: columns.statementHash ?? null,
      derivedFrom: columns.derivedFrom,
      job: columns.job ?? null,
    };
  }
  if (columns.metaSignature) {
    return { signature: columns.metaSignature, statementHash: columns.statementHash ?? null };
  }
  return null;
}
