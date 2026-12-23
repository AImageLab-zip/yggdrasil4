/**
 * Whether the person needs keys of their own, and so a data password (spec §8): only for end-to-end
 * encrypted projects, and for a server-encrypted one that still goes by them (an admin without a
 * second sign-in step, say). The server says it, and what the app has read since: someone invited to
 * an end-to-end encrypted project meanwhile. It only decides what is asked; which keys open a
 * project is decided in the crypto worker (`projects/data.ts`, `projectIdentityQuery`).
 */
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type { Me } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { invitationsQuery, projectsQuery } from "../projects/data.ts";

export function useNeedsOwnKeys(): boolean {
  const { data: me } = useQuery(meQuery);
  const projects = useQuery({ ...projectsQuery, enabled: false });
  const invitations = useQuery({ ...invitationsQuery, enabled: false });
  return (
    !!me?.needsOwnKeys ||
    !!projects.data?.some((project) => project.membership && project.encryption === "e2e") ||
    !!invitations.data?.some((invitation) => !invitation.open)
  );
}

const key = (userId: string) => `ygg-keys-later:${userId}`;
const listeners = new Set<() => void>();

function read(userId: string): boolean {
  try {
    return sessionStorage.getItem(key(userId)) === "1";
  } catch {
    return false;
  }
}

/** "Not now" to the data password: until this tab closes, only the projects that need it ask. */
export function putOffKeys(me: Pick<Me, "id">): void {
  try {
    sessionStorage.setItem(key(me.id), "1");
  } catch {
    // Storage refused: it is asked again at the next page.
  }
  for (const listener of listeners) listener();
}

export function useKeysPutOff(userId: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => read(userId),
  );
}
