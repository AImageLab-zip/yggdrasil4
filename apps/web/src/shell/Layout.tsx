import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useMatches, useNavigate } from "@tanstack/react-router";
import {
  Button,
  buttonClasses,
  Lockup,
  Logo,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
} from "@yggdrasil/ui";
import {
  ChevronDown,
  CircleUser,
  IdCard,
  KeyRound,
  Languages,
  Lock,
  LogOut,
  MonitorSmartphone,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { lazy, Suspense } from "react";
import type { Key } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { needsProfile } from "../account/needs.ts";
import { HelpButton } from "../assistant/HelpDialog.tsx";
import { meQuery, signOut } from "../auth/session.ts";
import { keyStatusQuery, lockKeys } from "../crypto/keys.ts";
import { GuideButton, GuideOffer } from "../guides/GuideContext.tsx";
import { LOCALE_NAMES, useLocale } from "../i18n/index.ts";
import { otherLocale, useChooseLocale } from "../i18n/LocaleSwitch.tsx";
import { KeysReplacedNotice, useKeysReplaced } from "../keys/KeysReplaced.tsx";
import { chooseTheme, THEMES, type Theme, useTheme } from "../theme.ts";
import { AboutButton } from "./AboutDialog.tsx";
import { DevelopedBy, InstitutionName } from "./Credit.tsx";
import { LegalLinks } from "./LegalLinks.tsx";

/** The welcome form loads only for the accounts that need it. */
const Welcome = lazy(async () => ({ default: (await import("../account/Welcome.tsx")).Welcome }));

const messages = defineMessages({
  skipToContent: { id: "shell.skipToContent", defaultMessage: "Skip to content" },
  home: { id: "shell.home", defaultMessage: "Yggdrasil home" },
  account: { id: "shell.account", defaultMessage: "Account" },
  profile: { id: "shell.profile", defaultMessage: "Profile" },
  devices: { id: "shell.devices", defaultMessage: "Devices" },
  passkeys: { id: "shell.passkeys", defaultMessage: "Passkeys" },
  security: { id: "shell.security", defaultMessage: "Security" },
  lock: { id: "shell.lock", defaultMessage: "Lock" },
  signOut: { id: "shell.signOut", defaultMessage: "Sign out" },
  console: { id: "shell.console", defaultMessage: "Console" },
  theme: { id: "shell.theme", defaultMessage: "Theme" },
});

const themeNames = defineMessages({
  system: { id: "shell.theme.system", defaultMessage: "System" },
  light: { id: "shell.theme.light", defaultMessage: "Light" },
  dark: { id: "shell.theme.dark", defaultMessage: "Dark" },
});

const languageMessage = defineMessage<{ language: string }>({
  id: "shell.language",
  defaultMessage: "Change the language to {language}",
});

/**
 * The signed-in account's menu: profile, devices, passkeys, security, lock, the language, sign-out and the theme. `compact` shows an
 * icon in place of the email address; so does a phone-width screen.
 */
export function AccountMenu({ compact = false }: { compact?: boolean }) {
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: keyStatus } = useQuery(keyStatusQuery);
  const locale = useLocale();
  const chooseLocale = useChooseLocale();
  const nextLocale = otherLocale(locale);
  const theme = useTheme();

  const onAction = async (key: Key) => {
    if (key === "language") chooseLocale(nextLocale);
    if (key === "profile") await navigate({ to: "/profile" });
    if (key === "devices") await navigate({ to: "/devices" });
    if (key === "passkeys") await navigate({ to: "/passkeys" });
    if (key === "security") await navigate({ to: "/security" });
    if (key === "lock") await lockKeys(queryClient, "manual");
    if (key === "sign-out") {
      await signOut(queryClient);
      await navigate({ to: "/sign-in" });
    }
  };

  if (!me) return null;
  return (
    <MenuTrigger>
      <Button variant="ghost" data-guide="account-menu">
        <CircleUser aria-hidden className={compact ? undefined : "sm:hidden"} />
        <span className={compact ? "sr-only" : "max-sm:sr-only sm:max-w-60 sm:truncate"}>
          {me.email}
        </span>
        <ChevronDown aria-hidden />
      </Button>
      <Menu
        placement="bottom end"
        aria-label={intl.formatMessage(messages.account)}
        onAction={(key) => void onAction(key)}
      >
        {!me.passkeyRequired && (
          <MenuItem id="profile" data-guide="menu-profile">
            <IdCard aria-hidden />
            <FormattedMessage {...messages.profile} />
          </MenuItem>
        )}
        {!me.passkeyRequired && (
          <MenuItem id="devices" data-guide="menu-devices">
            <MonitorSmartphone aria-hidden />
            <FormattedMessage {...messages.devices} />
          </MenuItem>
        )}
        <MenuItem id="passkeys" data-guide="menu-passkeys">
          <KeyRound aria-hidden />
          <FormattedMessage {...messages.passkeys} />
        </MenuItem>
        {!me.passkeyRequired && (
          <MenuItem id="security" data-guide="menu-security">
            <ShieldCheck aria-hidden />
            <FormattedMessage {...messages.security} />
          </MenuItem>
        )}
        {keyStatus?.unlocked && (
          <MenuItem id="lock" data-guide="menu-lock">
            <Lock aria-hidden />
            <FormattedMessage {...messages.lock} />
          </MenuItem>
        )}
        <MenuItem
          id="language"
          data-guide="menu-language"
          textValue={LOCALE_NAMES[nextLocale]}
          aria-label={intl.formatMessage(languageMessage, { language: LOCALE_NAMES[nextLocale] })}
        >
          <Languages aria-hidden />
          <span lang={nextLocale}>{LOCALE_NAMES[nextLocale]}</span>
        </MenuItem>
        <MenuItem id="sign-out" data-guide="menu-sign-out">
          <LogOut aria-hidden />
          <FormattedMessage {...messages.signOut} />
        </MenuItem>
        <MenuSection
          title={intl.formatMessage(messages.theme)}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[`theme-${theme}`]}
          onSelectionChange={(keys) => {
            const [key] = [...(keys === "all" ? [] : keys)];
            const next = String(key ?? "").replace(/^theme-/, "");
            if (THEMES.includes(next as Theme)) chooseTheme(next as Theme);
          }}
          data-guide="menu-theme"
        >
          {THEMES.map((id) => (
            <MenuItem key={id} id={`theme-${id}`} textValue={intl.formatMessage(themeNames[id])}>
              <FormattedMessage {...themeNames[id]} />
            </MenuItem>
          ))}
        </MenuSection>
      </Menu>
    </MenuTrigger>
  );
}

/**
 * The signed-in app: top bar, content and footer. Immersive pages (the workspace) bring their own
 * chrome once the keys are unlocked; until then they get the usual one, around the unlock screen.
 */
export function Layout() {
  const intl = useIntl();
  const { data: keyStatus } = useQuery(keyStatusQuery);
  const { data: me } = useQuery(meQuery);
  const keysReplaced = useKeysReplaced();
  const immersive = useMatches({
    select: (matches) => matches.some((match) => match.staticData.immersive),
  });
  // The welcome form (profile and terms) comes before any page, the workspace included.
  const welcome = !!me && needsProfile(me);
  if (immersive && keyStatus?.unlocked && !welcome) return <Outlet />;

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-fg">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded-control focus:bg-surface focus:p-2 focus:text-sm focus:focus-ring"
      >
        <FormattedMessage {...messages.skipToContent} />
      </a>
      <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line bg-surface px-2 sm:gap-4 sm:px-4">
        <Link
          to="/"
          aria-label={intl.formatMessage(messages.home)}
          className="rounded-control outline-none focus-visible:focus-ring"
        >
          {/* Smaller on a phone, where the bar has no pixel to spare. */}
          <Logo size={24} className="max-sm:h-5 max-sm:w-auto" />
        </Link>
        <InstitutionName className="max-sm:hidden" />
        <div className="flex-1" />
        <GuideOffer />
        <GuideButton />
        <HelpButton me={me} />
        {me?.isSuperadmin && !me.passkeyRequired && (
          <Link
            to="/admin"
            className={`${buttonClasses("ghost")} hover:bg-subtle focus-visible:focus-ring aria-[current=page]:text-ash-700`}
            data-guide="nav-console"
          >
            <SlidersHorizontal aria-hidden />
            <span className="max-sm:sr-only">
              <FormattedMessage {...messages.console} />
            </span>
          </Link>
        )}
        <AccountMenu />
      </header>
      <main id="content" className="flex-1 px-4 py-6">
        {keysReplaced && <KeysReplacedNotice key={keysReplaced} at={keysReplaced} />}
        {welcome ? (
          <Suspense fallback={null}>
            <Welcome />
          </Suspense>
        ) : (
          <Outlet />
        )}
      </main>
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line bg-surface px-4 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Lockup size="sm" />
          <DevelopedBy />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <LegalLinks />
          <AboutButton />
        </div>
      </footer>
    </div>
  );
}
