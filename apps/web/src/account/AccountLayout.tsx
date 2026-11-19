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
  if (!me) return null;
  const name = displayName(me);
  const tabs = me.passkeyRequired ? TABS.filter((tab) => tab.restricted) : TABS;
  const leave = async () => {
    await signOut(queryClient);
    await navigate({ to: "/sign-in" });
  };
  return (
    <div className="mx-auto flex h-full w-full max-w-[110rem] flex-col gap-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-2xl font-semibold">
            <FormattedMessage {...messages.title} />
          </h1>
          <p className="truncate text-sm text-fg-muted" data-guide="account-who">
            {name ? `${name} · ${me.email}` : me.email}
          </p>
        </div>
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
      </header>
      <nav
        aria-label={intl.formatMessage(messages.sections)}
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-line"
        data-guide="account-tabs"
      >
        {tabs.map(({ to, icon: Icon, label, guide }) => (
          <Link key={guide} to={to} className={tabClasses} data-guide={guide}>
            <Icon aria-hidden />
            <FormattedMessage {...label} />
          </Link>
        ))}
      </nav>
      <div className="min-h-0 flex-1">
        <Outlet />
      </div>
    </div>
  );
}
