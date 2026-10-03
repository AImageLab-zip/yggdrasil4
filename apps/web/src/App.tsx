import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { ToastRegion } from "@yggdrasil/ui";
import { useEffect, useState } from "react";
import { I18nProvider } from "react-aria-components";
import { IntlProvider } from "react-intl";
import { sessionEvents } from "./api/client.ts";
import { meQuery } from "./auth/session.ts";
import { locale, messages } from "./i18n/index.ts";
import { createAppRouter } from "./router.tsx";
import { toasts } from "./toasts.ts";

export function App() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // 401s are handled by the API client; other errors are shown, not retried blindly.
          queries: { retry: false, refetchOnWindowFocus: false },
        },
      }),
  );
  const [router] = useState(() => createAppRouter(queryClient));

  useEffect(() => {
    // The session ended under a signed-in page: drop everything and let the route guard send
    // the user to sign-in. On a cold start nobody is signed in yet and the guard handles it.
    const onEnded = () => {
      if (!queryClient.getQueryData(meQuery.queryKey)) return;
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, null);
      void router.invalidate();
    };
    sessionEvents.addEventListener("ended", onEnded);
    return () => sessionEvents.removeEventListener("ended", onEnded);
  }, [queryClient, router]);

  return (
    <IntlProvider locale={locale} defaultLocale="en" messages={messages}>
      <I18nProvider locale={locale}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
          <ToastRegion queue={toasts} />
        </QueryClientProvider>
      </I18nProvider>
    </IntlProvider>
  );
}
