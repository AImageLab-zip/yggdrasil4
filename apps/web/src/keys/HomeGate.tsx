/**
 * The projects page asks for the data password of those who need one, once per tab: "Not now" opens
 * the page, and leaves only the end-to-end encrypted projects closed until they are opened. Nobody
 * else is asked anything.
 */
import { useQuery } from "@tanstack/react-query";
import { Outlet } from "@tanstack/react-router";
import { meQuery } from "../auth/session.ts";
import { KeyGate } from "./KeyGate.tsx";
import { putOffKeys, useKeysPutOff, useNeedsOwnKeys } from "./ownKeys.ts";

export function HomeGate() {
  const { data: me } = useQuery(meQuery);
  const later = useKeysPutOff(me?.id ?? "");
  const needed = useNeedsOwnKeys();
  if (!me || !needed || later) return <Outlet />;
  return <KeyGate onLater={() => putOffKeys(me)} />;
}
