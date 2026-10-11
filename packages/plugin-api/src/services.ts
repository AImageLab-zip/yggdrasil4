/**
 * What the host offers a type's input beyond its value (WP-84): relations pick among the
 * annotations of the target's patient, attachments store and fetch encrypted files. The task
 * panel provides them through `AnnotationServicesContext`; elsewhere (the wizard's preview, a
 * conflict's saved version) there are none, and inputs show their value without them.
 */
import { createContext, useContext } from "react";

/** An annotation a relation may link: one the reader may see on the target's patient. */
export interface LinkableAnnotation {
  readonly id: string;
  /** Its task's ID, for a relation task that links only some tasks' annotations. */
  readonly taskId: string;
  /** What readers call it ("Lesions: Tumour 2"), already resolved for display. */
  readonly label: string;
  /** Where it lies ("Baseline › CT"), already resolved for display. */
  readonly description?: string;
}

/** A file stored as an encrypted derived asset: what an attachment's body records of it. */
export interface StoredFile {
  readonly asset: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
}

export interface AnnotationServices {
  /** The annotations relations may link on the field's target. */
  readonly linkable?: readonly LinkableAnnotation[];
  /**
   * Encrypts `file` on this device and stores it as a derived asset filed under the field's
   * target; resolves to what the body records. Rejects with an `Error` whose message is a
   * problem slug (`too-large`, `offline`, …) when it could not.
   */
  readonly attach?: (file: File) => Promise<StoredFile>;
  /** Decrypts a stored file and saves it on the reader's device (never in browser storage). */
  readonly download?: (file: StoredFile) => Promise<void>;
}

export const AnnotationServicesContext = createContext<AnnotationServices>({});

/** The host's services for the input being rendered (none outside a task panel). */
export function useAnnotationServices(): AnnotationServices {
  return useContext(AnnotationServicesContext);
}
