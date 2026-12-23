/**
 * Kept uploads: what an upload has written so far, so that running the same command again after
 * an interruption (Ctrl+C, a crash, a lost connection) goes on where it stopped, and after it
 * finished sends only files it has not stored yet. One file per server, account, project and
 * folder under the config directory's `uploads/`, sealed as a
 * `draft-store` small object (specs/ygg1 §10.2) under the key derived from the identity, as the
 * web app keeps its kept uploads. It holds row and asset IDs, asset identities (remapped SOP
 * Instance UIDs or SHA-256 digests of de-identified bytes) and their de-identified metadata, and
 * the pseudonyms the run used; never a file's bytes, never a real patient ID.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { draftStoreKey, type Identity, openSmallObject, sealSmallObject } from "@yggdrasil/crypto";
import { sha256Hex } from "./bytes.ts";
import { configDir, readOptional, writePrivate } from "./config.ts";
import type { SealedMeta, UploadedSeriesRows } from "./run.ts";

const KIND = "ygg-cli-upload";

/** What `UploadRun.snapshot` keeps: JSON, no plaintext and no keys. */
export interface RunSnapshot {
  readonly v: 1;
  readonly ids: readonly (readonly [string, string])[];
  readonly written: readonly string[];
  readonly complete: readonly string[];
  readonly finished: readonly string[];
  readonly completion: readonly (readonly [string, Record<string, boolean>])[];
  readonly assetMetas: readonly (readonly [string, SealedMeta])[];
  readonly assetIds: readonly (readonly [string, string])[];
  readonly pending: readonly (readonly [string, string])[];
  readonly uploaded: readonly (readonly [string, UploadedSeriesRows])[];
  /** Absent in uploads kept before re-upload matching reached the command line. */
  readonly adopted?: readonly string[];
}

/** A kept upload: where it goes and how far it got. */
export interface KeptUpload {
  readonly kind: typeof KIND;
  readonly server: string;
  readonly projectId: string;
  readonly folder: string;
  readonly siteId: string;
  /** The pseudonym of each plan patient (by plan key) when the upload started. */
  readonly pseudonyms: readonly (readonly [string, string])[];
  /** The timepoint of each plan study (`<patient key>/<study key>`) when the upload started. */
  readonly timepoints: readonly (readonly [string, string])[];
  readonly run: RunSnapshot;
}

/** The file of one upload. */
export class UploadState {
  /** Writes in the order `save` was called, so an older snapshot never lands after a newer one. */
  private writes: Promise<void> = Promise.resolve();

  private constructor(
    readonly path: string,
    private readonly key: Uint8Array,
    private readonly projectId: string,
    /** The account's own key, for what it sealed before the server held an identity (spec §8). */
    private readonly earlier?: Uint8Array,
  ) {}

  static async of(
    identity: Identity,
    userId: string,
    server: string,
    projectId: string,
    folder: string,
    own?: Identity,
  ): Promise<UploadState> {
    const name = await sha256Hex(`${server}\n${userId}\n${projectId}\n${folder}`);
    const key = await draftStoreKey(identity, userId);
    const earlier = own && (await draftStoreKey(own, userId));
    return new UploadState(join(configDir(), "uploads", `${name}.ygg`), key, projectId, earlier);
  }

  /** The kept upload, if there is one; one that does not open (another identity) is dropped. */
  async load(): Promise<KeptUpload | undefined> {
    const sealed = await readOptional(this.path);
    if (!sealed) return undefined;
    for (const key of [this.key, ...(this.earlier ? [this.earlier] : [])]) {
      try {
        const plaintext = openSmallObject(key, sealed, {
          type: "draft-store",
          objectId: this.projectId,
        });
        const kept = JSON.parse(new TextDecoder().decode(plaintext)) as KeptUpload;
        return kept.kind === KIND && kept.projectId === this.projectId ? kept : undefined;
      } catch {
        // Sealed under the other key, or damaged.
      }
    }
    return undefined;
  }

  save(kept: Omit<KeptUpload, "kind">): Promise<void> {
    const plaintext = new TextEncoder().encode(JSON.stringify({ kind: KIND, ...kept }));
    const sealed = sealSmallObject(this.key, plaintext, {
      type: "draft-store",
      objectId: this.projectId,
    });
    // A failed write does not stop the later ones; its caller still sees the failure.
    const write = this.writes.then(() => writePrivate(this.path, sealed));
    this.writes = write.catch(() => undefined);
    return write;
  }

  discard(): Promise<void> {
    const write = this.writes.then(() => rm(this.path, { force: true }));
    this.writes = write.catch(() => undefined);
    return write;
  }
}
