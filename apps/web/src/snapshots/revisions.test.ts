// @vitest-environment node
import "fake-indexeddb/auto";
import { createProjectEpoch, ready, uuidv7, wrapEpochKeyFor } from "@yggdrasil/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { Annotation } from "../annotate/api.ts";
import { encryptedPayload } from "../annotate/api.ts";
import { toBase64 } from "../crypto/keys.ts";
import { ProjectLog, person, sync, worker } from "../crypto/testing.ts";
import { type CheckedSnapshot, matchSnapshot, type SnapshotRow } from "./api.ts";

// An export of a snapshot opens each annotation at the revision the snapshot froze, which may be
// older than one this browser has already read as current.

beforeAll(ready);

const encoder = new TextEncoder();
const PAYLOAD = { body: { label: "lesion" }, selector: { space: "pixel" } };

describe("an export of a snapshot", () => {
  it("opens annotations at the snapshot's revision after a later one was read", async () => {
    const keys = worker();
    const bundle = await keys.setUp(uuidv7());
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    const epoch = createProjectEpoch();
    await log.publishEpoch(epoch);
    await sync(keys, log);
    const { projectId } = log;
    await keys.openWrap(projectId, {
      epoch: 1,
      key: await wrapEpochKeyFor(projectId, epoch, bundle.x25519),
      chain: [],
    });

    const userId = bundle.userId;
    const id = uuidv7();
    const target = { kind: "series" as const, id: uuidv7() };
    const task = "finding@3";
    const revisionOf = async (revision: number, label: string): Promise<Annotation> => {
      const signed = await keys.sealAnnotation(
        projectId,
        {
          annotationId: id,
          revision,
          context: { targetKind: target.kind, targetId: target.id, task },
          consensus: null,
          derivedFrom: [],
        },
        encoder.encode(JSON.stringify({ ...PAYLOAD, body: { label } })),
      );
      return {
        id,
        revision,
        target,
        task,
        type: "finding",
        status: "submitted",
        correction: false,
        reference: false,
        published: false,
        reading: 1,
        patientId: uuidv7(),
        studyId: null,
        seriesId: target.id,
        siteId: uuidv7(),
        assetId: null,
        assets: [],
        created: "2026-10-20T09:00:00Z",
        modified: "2026-10-20T09:00:00Z",
        updatedAt: "2026-10-20T09:00:00Z",
        deletedAt: null,
        provenance: { actor: { kind: "user", id: userId }, method: "manual" },
        payload: {
          enc: toBase64(signed.sealed),
          epoch: signed.epoch,
          keyMode: "derived",
          signedBy: { user: userId, signature: toBase64(signed.signedBy.signature) },
        },
      } as Annotation;
    };
    const frozen = await revisionOf(1, "lesion");
    const current = await revisionOf(2, "cyst");

    // The admin has looked at the item since: revision 2 is what this browser read as current.
    const [opened] = await keys.openAnnotations(projectId, [encryptedPayload(current)]);
    expect(opened).toMatchObject({ revision: 2 });

    const row = { id: uuidv7() } as SnapshotRow;
    const checked: CheckedSnapshot = {
      row,
      entries: [{ kind: "annotation", id, revision: 1, status: "submitted", task }],
      verification: { status: "verified", signer: userId },
    };
    const { matched, leftOut } = await matchSnapshot(
      projectId,
      checked,
      new Map([["finding", "finding"]]),
      keys,
      async () => [frozen],
    );
    expect(leftOut).toEqual([]);
    expect(matched.map((m) => [m.row.revision, m.payload.body])).toEqual([
      [1, { label: "lesion" }],
    ]);

    // Opening the frozen revision did not lower the floor: revision 1 as current is still refused.
    expect(await keys.openAnnotations(projectId, [encryptedPayload(frozen)])).toMatchObject([
      { error: "rejected" },
    ]);
  });
});
