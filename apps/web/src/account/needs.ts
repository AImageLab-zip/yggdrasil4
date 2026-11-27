import type { Me } from "../api/client.ts";

/**
 * The account still has to give its profile or accept the research-use terms in force (again,
 * after a new version).
 */
export function needsProfile(me: Me): boolean {
  return !me.profile || !me.termsAcceptedAt;
}
