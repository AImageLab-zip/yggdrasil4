import { type ErrorComponentProps, Link } from "@tanstack/react-router";
import { Button, buttonClasses, PageState } from "@yggdrasil/ui";
import { ArrowLeft, CircleAlert, Compass, Lock, RotateCw } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect } from "react";
import { defineMessages, FormattedMessage } from "react-intl";

const messages = defineMessages({
  notFoundTitle: { id: "routes.notFoundTitle", defaultMessage: "Page not found" },
  notFound: {
    id: "routes.notFound",
    defaultMessage: "The address is mistyped, or the page has moved.",
  },
  home: { id: "routes.home", defaultMessage: "Go to the start page" },
  errorTitle: { id: "routes.errorTitle", defaultMessage: "This page failed to load" },
  error: {
    id: "routes.error",
    defaultMessage: "A new version may have been installed. Reload the page to retry.",
  },
  reload: { id: "routes.reloadButton", defaultMessage: "Reload" },
  details: { id: "routes.details", defaultMessage: "Technical details" },
  consoleTitle: { id: "routes.consoleTitle", defaultMessage: "The Console is for superadmins" },
  console: {
    id: "routes.console",
    defaultMessage: "Your account cannot open it. Your projects are on the start page.",
  },
});

/** True inside the signed-in layout, whose `main` holds the page: states then add none. */
export const InLayout = createContext(false);

/** One `main` landmark per page: the layout's, or the state's own outside it. */
function Frame({ children }: { children: ReactNode }) {
  return useContext(InLayout) ? children : <main>{children}</main>;
}

const back = `${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`;

function HomeLink() {
  return (
    <Link to="/" className={back}>
      <ArrowLeft aria-hidden />
      <FormattedMessage {...messages.home} />
    </Link>
  );
}

export function NotFound() {
  return (
    <Frame>
      <PageState
        icon={Compass}
        title={<FormattedMessage {...messages.notFoundTitle} />}
        description={<FormattedMessage {...messages.notFound} />}
        action={<HomeLink />}
        data-guide="not-found"
      />
    </Frame>
  );
}

/** The not-found page inside the app's layout (kept for pages that render it themselves). */
export const NotFoundInLayout = NotFound;

/** What the console shows an account that is not a superadmin (a link someone was sent). */
export function ConsoleRestricted() {
  return (
    <PageState
      icon={Lock}
      title={<FormattedMessage {...messages.consoleTitle} />}
      description={<FormattedMessage {...messages.console} />}
      action={<HomeLink />}
      data-guide="console-restricted"
    />
  );
}

/** A page's code that could not be fetched: an older build's chunk, after a deployment. */
function isChunkError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|Importing a module script failed|error loading dynamically imported/i.test(
      error.message,
    )
  );
}

/** Where this tab notes that it already reloaded once for a missing chunk on a path. */
const RELOADED_KEY = "ygg.reloadedForChunk";

/** Reloads once per path for a missing chunk: a stale tab picks up the new build by itself. */
function useReloadOnceForChunk(error: unknown): void {
  useEffect(() => {
    if (!isChunkError(error)) return;
    try {
      if (sessionStorage.getItem(RELOADED_KEY) === location.pathname) return;
      sessionStorage.setItem(RELOADED_KEY, location.pathname);
    } catch {
      // Without storage a reload could repeat: leave it to the button.
      return;
    }
    location.reload();
  }, [error]);
}

export function RouteError({ error }: ErrorComponentProps) {
  useReloadOnceForChunk(error);
  return (
    <Frame>
      <PageState
        icon={CircleAlert}
        title={<FormattedMessage {...messages.errorTitle} />}
        description={<FormattedMessage {...messages.error} />}
        action={
          <Button variant="primary" onPress={() => location.reload()}>
            <RotateCw aria-hidden />
            <FormattedMessage {...messages.reload} />
          </Button>
        }
        details={
          <details className="text-xs text-fg-muted">
            <summary className="cursor-default rounded-control focus-visible:focus-ring">
              <FormattedMessage {...messages.details} />
            </summary>
            <pre className="mt-1 overflow-auto whitespace-pre-wrap break-words font-mono">
              {error instanceof Error ? error.message : String(error)}
            </pre>
          </details>
        }
        data-guide="route-error"
      />
    </Frame>
  );
}
