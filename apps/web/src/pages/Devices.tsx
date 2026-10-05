import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Badge, Button } from "@yggdrasil/ui";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { sessionsQuery, signOut } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  title: { id: "devices.title", defaultMessage: "Devices" },
  intro: {
    id: "devices.intro",
    defaultMessage:
      "Browsers signed in to this account. Revoking one signs it out at its next request.",
  },
  listLabel: { id: "devices.listLabel", defaultMessage: "Signed-in devices" },
  thisDevice: { id: "devices.thisDevice", defaultMessage: "This device" },
  unknownBrowser: { id: "devices.unknownBrowser", defaultMessage: "Unknown browser" },
  methodOtp: { id: "devices.methodOtp", defaultMessage: "Email code" },
  methodPasskey: { id: "devices.methodPasskey", defaultMessage: "Passkey" },
  unknownNetwork: { id: "devices.unknownNetwork", defaultMessage: "unknown" },
  revoke: { id: "devices.revoke", defaultMessage: "Revoke" },
  revoked: { id: "devices.revoked", defaultMessage: "Device signed out" },
  signOut: { id: "devices.signOut", defaultMessage: "Sign out" },
  loading: { id: "devices.loading", defaultMessage: "Loading devices…" },
});

const detailsMessage = defineMessage<{ created: string; lastSeen: string; network: string }>({
  id: "devices.details",
  defaultMessage: "Signed in {created} · last active {lastSeen} · network {network}",
});

type DeviceSession = Schemas["DeviceSession"];

export function DevicesPage() {
  usePageGuide(TOURS.devices);
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const sessions = useQuery(sessionsQuery);

  const revoke = useMutation({
    mutationFn: async (id: string) =>
      unwrap(
        await api.DELETE("/v1/me/sessions/{session_id}", { params: { path: { session_id: id } } }),
      ),
    onSuccess: async () => {
      toasts.add({ title: intl.formatMessage(messages.revoked), tone: "ok" }, { timeout: 5000 });
      await queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey });
    },
    onError: (error) => toasts.add({ title: errorMessage(intl, error), tone: "error" }),
  });
  const leave = async () => {
    await signOut(queryClient);
    await navigate({ to: "/sign-in" });
  };

  const when = (value: string) =>
    intl.formatDate(value, { dateStyle: "medium", timeStyle: "short" });

  const describe = (session: DeviceSession) =>
    intl.formatMessage(detailsMessage, {
      created: when(session.createdAt),
      lastSeen: when(session.lastSeenAt),
      network: session.ipPrefix ?? intl.formatMessage(messages.unknownNetwork),
    });

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>
      {sessions.isPending && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {sessions.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, sessions.error)}
        </p>
      )}
      {sessions.data && (
        <ul
          aria-label={intl.formatMessage(messages.listLabel)}
          className="flex flex-col divide-y divide-line rounded-panel border border-line bg-surface"
          data-guide="devices-list"
        >
          {sessions.data.map((session) => (
            <li
              key={session.id}
              className="flex flex-wrap items-center gap-3 p-3"
              data-guide="device"
              data-current={session.current || undefined}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">
                    {session.userAgent ?? intl.formatMessage(messages.unknownBrowser)}
                  </span>
                  {session.current && (
                    <Badge tone="ash">
                      <FormattedMessage {...messages.thisDevice} />
                    </Badge>
                  )}
                  <Badge>
                    <FormattedMessage
                      {...(session.method === "passkey"
                        ? messages.methodPasskey
                        : messages.methodOtp)}
                    />
                  </Badge>
                </div>
                <span className="text-xs text-fg-muted">{describe(session)}</span>
              </div>
              {session.current ? (
                <Button onPress={() => void leave()}>
                  <FormattedMessage {...messages.signOut} />
                </Button>
              ) : (
                <Button
                  variant="danger"
                  onPress={() => revoke.mutate(session.id)}
                  isPending={revoke.isPending && revoke.variables === session.id}
                  data-guide="device-revoke"
                >
                  <FormattedMessage {...messages.revoke} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
