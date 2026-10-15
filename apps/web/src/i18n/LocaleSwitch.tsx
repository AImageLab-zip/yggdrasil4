import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@yggdrasil/ui";
import { Languages } from "lucide-react";
import { useEffect } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { api, type Me, unwrap } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { toasts } from "../toasts.ts";
import {
  chooseLocale,
  followAccountLocale,
  LOCALE_NAMES,
  LOCALES,
  type Locale,
  useLocale,
} from "./index.ts";

const switchToMessage = defineMessage<{ language: string }>({
  id: "language.switchTo",
  defaultMessage: "Change the language to {language}",
});

const messages = defineMessages({
  notSaved: {
    id: "language.notSaved",
    defaultMessage: "The language changed here, but the account did not keep it. Try again later.",
  },
});

function setAccountLocale(queryClient: QueryClient, locale: Me["locale"]): void {
  queryClient.setQueryData(meQuery.queryKey, (old: Me | null | undefined) =>
    old ? { ...old, locale } : old,
  );
}

async function saveAccountLocale(locale: Locale): Promise<Me["locale"]> {
  return unwrap(await api.PUT("/v1/me/locale", { body: { locale } })).locale;
}

/**
 * Keeps the interface in the account's language: when the account is known, its choice wins over
 * this browser's, unless a choice made here while signed out has to reach it first.
 */
export function LocaleSync() {
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  useEffect(() => {
    if (!me) return;
    const pending = followAccountLocale(me.locale);
    if (pending && pending !== me.locale) {
      saveAccountLocale(pending)
        .then((locale) => setAccountLocale(queryClient, locale))
        .catch(() => {});
    }
  }, [me, queryClient]);
  return null;
}

/** Switch the interface language, and the account's when signed in. */
export function useChooseLocale(): (locale: Locale) => void {
  const intl = useIntl();
  const queryClient = useQueryClient();
  return (locale) => {
    const me = queryClient.getQueryData(meQuery.queryKey);
    chooseLocale(locale, Boolean(me));
    if (!me) return;
    setAccountLocale(queryClient, locale);
    saveAccountLocale(locale).catch(() => {
      toasts.add({ title: intl.formatMessage(messages.notSaved), tone: "error" });
    });
  };
}

/** The other language, for a two-language switch. */
export function otherLocale(locale: Locale): Locale {
  return LOCALES.find((other) => other !== locale) ?? "en";
}

/**
 * A button naming the other language in that language ("Italiano", "English"): the sign-in page
 * and the other pages without the account menu.
 */
export function LanguageButton({ guide }: { guide?: string }) {
  const intl = useIntl();
  const locale = useLocale();
  const choose = useChooseLocale();
  const next = otherLocale(locale);
  return (
    <Button
      variant="ghost"
      onPress={() => choose(next)}
      aria-label={intl.formatMessage(switchToMessage, { language: LOCALE_NAMES[next] })}
      data-guide={guide}
    >
      <Languages aria-hidden />
      <span lang={next}>{LOCALE_NAMES[next]}</span>
    </Button>
  );
}
