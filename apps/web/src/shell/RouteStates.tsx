import { type ErrorComponentProps, Link } from "@tanstack/react-router";
import { defineMessages, FormattedMessage } from "react-intl";

const messages = defineMessages({
  notFoundTitle: { id: "routes.notFoundTitle", defaultMessage: "Page not found" },
  home: { id: "routes.home", defaultMessage: "Go to the start page" },
  errorTitle: { id: "routes.errorTitle", defaultMessage: "This page failed to load" },
  reload: { id: "routes.reload", defaultMessage: "Reload the page to try again." },
});

function NotFoundContent() {
  return (
    <>
      <h1 className="text-xl font-semibold">
        <FormattedMessage {...messages.notFoundTitle} />
      </h1>
      <Link to="/" className="text-sm text-ash-600 underline">
        <FormattedMessage {...messages.home} />
      </Link>
    </>
  );
}

export function NotFound() {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-2 p-8">
      <NotFoundContent />
    </main>
  );
}

/** The not-found page inside the app's layout, which has the page's `main` already. */
export function NotFoundInLayout() {
  return (
    <div className="mx-auto flex max-w-md flex-col gap-2 p-8" data-guide="not-found">
      <NotFoundContent />
    </div>
  );
}

export function RouteError({ error }: ErrorComponentProps) {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-2 p-8">
      <h1 className="text-xl font-semibold">
        <FormattedMessage {...messages.errorTitle} />
      </h1>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.reload} />
      </p>
      <pre className="overflow-auto font-mono text-xs text-fg-muted">
        {error instanceof Error ? error.message : String(error)}
      </pre>
    </main>
  );
}
