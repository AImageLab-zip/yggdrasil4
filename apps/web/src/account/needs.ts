import type { Me } from "../api/client.ts";

/**
 * The account still has to give its profile or accept the research-use terms in force (again,
 * after a new version). A superadmin without a passkey registers one first.
 */
export function needsProfile(me: Me): boolean {
  return !me.passkeyRequired && (!me.profile || !me.termsAcceptedAt);
}
