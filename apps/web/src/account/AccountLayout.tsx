/**
 * The account, as one area: who is signed in, sign-out, and a tab per part (profile and
 * preferences, security, passkeys, devices), each its own address under `/account`. A superadmin
 * who must register a passkey first sees that tab alone.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, type LinkProps, Outlet, useNavigate } from "@tanstack/react-router";
import { Button } from "@yggdrasil/ui";
import {
  IdCard,
  KeyRound,
  Lock,
  LogOut,
  type LucideIcon,
  MonitorSmartphone,
  ShieldCheck,
} from "lucide-react";
import { defineMessages, FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { meQuery, signOut } from "../auth/session.ts";
import { keyStatusQuery, lockKeys } from "../crypto/keys.ts";
import { useAutoUnlock } from "../keys/autoUnlock.ts";
import { displayName } from "../shell/AccountMenu.tsx";

const messages = defineMessages({
  title: { id: "account.title", defaultMessage: "Account" },
  sections: { id: "account.sections", defaultMessage: "Account sections" },
  profile: { id: "account.tab.profile", defaultMessage: "Profile" },
  security: { id: "account.tab.security", defaultMessage: "Security" },
  passkeys: { id: "account.tab.passkeys", defaultMessage: "Passkeys" },
  devices: { id: "account.tab.devices", defaultMessage: "Devices" },
  lock: { id: "account.lock", defaultMessage: "Lock" },
  signOut: { id: "account.signOut", defaultMessage: "Sign out" },
});

const TABS: readonly {
  to: LinkProps["to"];
  icon: LucideIcon;
  label: MessageDescriptor;
  guide: string;
  /** Shown to a superadmin who must register a passkey before anything else. */
  restricted?: boolean;
}[] = [
  { to: "/account/profile", icon: IdCard, label: messages.profile, guide: "account-tab-profile" },
  {
    to: "/account/security",
    icon: ShieldCheck,
    label: messages.security,
    guide: "account-tab-security",
  },
  {
    to: "/account/passkeys",
    icon: KeyRound,
    label: messages.passkeys,
    guide: "account-tab-passkeys",
    restricted: true,
  },
  {
    to: "/account/devices",
    icon: MonitorSmartphone,
    label: messages.devices,
    guide: "account-tab-devices",
  },
];

const tabClasses =
  "-mb-px flex h-control items-center gap-1.5 border-b-2 border-transparent px-control-x text-sm font-medium whitespace-nowrap text-fg-muted outline-none hover:text-fg focus-visible:focus-ring aria-[current=page]:border-ash-600 aria-[current=page]:text-fg [&_svg]:size-4";

export function AccountLayout() {
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: keyStatus } = useQuery(keyStatusQuery);
  // Profile, Passkeys and Devices sit outside the key gate: unlock with this browser's key here
  // too, so a reload on them does not leave a trusted browser locked.
  useAutoUnlock();
  if (!me) return null;
  const name = displayName(me);
  const tabs = me.passkeyRequired ? TABS.filter((tab) => tab.restricted) : TABS;
  const leave = async () => {
    await signOut(queryClient);
    await navigate({ to: "/sign-in" });
  };
  return (
    // The actions follow the section tabs in the DOM (keyboard order: navigation before Sign
    // out) and sit at the header's end on screen.
    <div className="mx-auto grid h-full w-full max-w-[110rem] grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_auto_minmax(0,1fr)] gap-x-4 gap-y-4">
      <header className="col-start-1 row-start-1 flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="truncate text-sm text-fg-muted" data-guide="account-who">
          {name ? `${name} · ${me.email}` : me.email}
        </p>
      </header>
      <nav
        aria-label={intl.formatMessage(messages.sections)}
        className="col-span-2 row-start-2 flex shrink-0 gap-1 overflow-x-auto border-b border-line"
        data-guide="account-tabs"
      >
        {tabs.map(({ to, icon: Icon, label, guide }) => (
          <Link key={guide} to={to} className={tabClasses} data-guide={guide}>
            <Icon aria-hidden />
            <FormattedMessage {...label} />
          </Link>
        ))}
      </nav>
      <div className="col-start-2 row-start-1 flex flex-wrap items-center justify-end gap-2 self-center">
        {keyStatus?.unlocked && (
          <Button onPress={() => void lockKeys(queryClient, "manual")} data-guide="account-lock">
            <Lock aria-hidden />
            <FormattedMessage {...messages.lock} />
          </Button>
        )}
        <Button onPress={() => void leave()} data-guide="account-sign-out">
          <LogOut aria-hidden />
          <FormattedMessage {...messages.signOut} />
        </Button>
      </div>
      <div className="col-span-2 row-start-3 min-h-0">
        <Outlet />
      </div>
    </div>
  );
}
