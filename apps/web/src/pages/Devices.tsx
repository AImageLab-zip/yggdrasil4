import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Cell, Column, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import { LogOut } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { browserName } from "../account/browser.ts";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { sessionsQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  title: { id: "devices.title", defaultMessage: "Devices" },
  intro: {
    id: "devices.intro",
    defaultMessage: "Signed-in browsers.",
  },
  listLabel: { id: "devices.listLabel", defaultMessage: "Signed-in devices" },
  thisDevice: { id: "devices.thisDevice", defaultMessage: "This device" },
  methodOtp: { id: "devices.methodOtp", defaultMessage: "Email code" },
  methodPasskey: { id: "devices.methodPasskey", defaultMessage: "Passkey" },
  unknownNetwork: { id: "devices.unknownNetwork", defaultMessage: "unknown" },
  revoke: { id: "devices.revoke", defaultMessage: "Revoke" },
  revoked: { id: "devices.revoked", defaultMessage: "Device signed out" },
  loading: { id: "devices.loading", defaultMessage: "Loading devices…" },
  device: { id: "devices.device", defaultMessage: "Device" },
  method: { id: "devices.method", defaultMessage: "Signed in with" },
  signedIn: { id: "devices.signedIn", defaultMessage: "Signed in" },
  lastActive: { id: "devices.lastActive", defaultMessage: "Last active" },
  network: { id: "devices.network", defaultMessage: "Network" },
  actions: { id: "devices.actions", defaultMessage: "Actions" },
  signOutOthers: { id: "devices.signOutOthers", defaultMessage: "Sign out everywhere else" },
  signedOutOthers: {
    id: "devices.signedOutOthers",
    defaultMessage: "Other sessions signed out",
  },
});

const deviceMessage = defineMessage<{ browser: string; system: string }>({
  id: "devices.name",
  defaultMessage:
    "{browser, select, unknown {Unknown browser} other {{browser}}}{system, select, unknown {} other { on {system}}}",
});

type DeviceSession = Schemas["DeviceSession"];

/**
 * The browsers signed in to the account (spec §9): which one, how it signed in, when, from which
 * network; revoking one signs it out at its next request, and every other one at once.
 */
export function DevicesPage() {
  usePageGuide(TOURS.devices);
  const intl = useIntl();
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
  const signOutOthers = useMutation({
    mutationFn: async () => unwrap(await api.POST("/v1/me/sessions/sign-out-others")),
    onSuccess: async () => {
      toasts.add(
        { title: intl.formatMessage(messages.signedOutOthers), tone: "ok" },
        { timeout: 5000 },
      );
      await queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey });
    },
    onError: (error) => toasts.add({ title: errorMessage(intl, error), tone: "error" }),
  });

  const when = (value: string) =>
    intl.formatDate(value, { dateStyle: "medium", timeStyle: "short" });
  const name = (session: DeviceSession) => {
    const { browser, system } = browserName(session.userAgent);
    return intl.formatMessage(deviceMessage, {
      browser: browser ?? "unknown",
      system: system ?? "unknown",
    });
  };
  const others = (sessions.data ?? []).filter((session) => !session.current).length;

  return (
    <section
      className="flex max-h-full min-h-0 flex-col rounded-panel border border-line bg-surface"
      aria-labelledby="devices-title"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-4 pb-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id="devices-title" className="text-sm font-semibold">
            <FormattedMessage {...messages.title} />
          </h2>
          <p className="text-xs text-fg-muted">
            <FormattedMessage {...messages.intro} />
          </p>
        </div>
        <Button
          onPress={() => signOutOthers.mutate()}
          isPending={signOutOthers.isPending}
          isDisabled={others === 0}
          data-guide="security-sign-out-others"
        >
          <LogOut aria-hidden />
          <FormattedMessage {...messages.signOutOthers} />
        </Button>
      </header>
      {sessions.isPending && (
        <p className="px-4 pb-4 text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {sessions.isError && (
        <p role="alert" className="px-4 pb-4 text-sm text-error-fg">
          {errorMessage(intl, sessions.error)}
        </p>
      )}
      {sessions.data && (
        <div className="min-h-0 overflow-auto border-t border-line" data-guide="devices-list">
          <Table aria-label={intl.formatMessage(messages.listLabel)}>
            <TableHeader className="sticky top-0 z-10 bg-surface">
              <Column isRowHeader className="ps-4">
                {intl.formatMessage(messages.device)}
              </Column>
              <Column className="max-sm:hidden">{intl.formatMessage(messages.method)}</Column>
              <Column className="max-lg:hidden">{intl.formatMessage(messages.signedIn)}</Column>
              <Column className="max-sm:hidden">{intl.formatMessage(messages.lastActive)}</Column>
              <Column className="max-xl:hidden">{intl.formatMessage(messages.network)}</Column>
              <Column>
                <span className="sr-only">{intl.formatMessage(messages.actions)}</span>
              </Column>
            </TableHeader>
            <TableBody items={sessions.data}>
              {(session) => (
                <Row data-guide="device" data-current={session.current || undefined}>
                  <Cell className="py-2 ps-4 align-middle">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="font-medium" title={session.userAgent ?? undefined}>
                        {name(session)}
                      </span>
                      {session.current && (
                        <Badge tone="ok">
                          <FormattedMessage {...messages.thisDevice} />
                        </Badge>
                      )}
                    </span>
                    {/* At phone width the method and last activity move under the name, so
                        the row's action stays on screen. */}
                    <span className="block text-xs text-fg-muted sm:hidden">
                      <FormattedMessage
                        {...(session.method === "passkey"
                          ? messages.methodPasskey
                          : messages.methodOtp)}
                      />
                      {" · "}
                      {when(session.lastSeenAt)}
                    </span>
                  </Cell>
                  <Cell className="py-2 align-middle whitespace-nowrap max-sm:hidden">
                    <FormattedMessage
                      {...(session.method === "passkey"
                        ? messages.methodPasskey
                        : messages.methodOtp)}
                    />
                  </Cell>
                  <Cell className="py-2 align-middle whitespace-nowrap max-lg:hidden">
                    {when(session.createdAt)}
                  </Cell>
                  <Cell className="py-2 align-middle whitespace-nowrap max-sm:hidden">
                    {when(session.lastSeenAt)}
                  </Cell>
                  <Cell className="py-2 align-middle font-mono text-xs max-xl:hidden">
                    {session.ipPrefix ?? intl.formatMessage(messages.unknownNetwork)}
                  </Cell>
                  <Cell className="py-2 pe-3 text-end align-middle">
                    {/* This browser signs out from the account's header. */}
                    {session.current ? null : (
                      <Button
                        variant="danger"
                        onPress={() => revoke.mutate(session.id)}
                        isPending={revoke.isPending && revoke.variables === session.id}
                        className="h-7 px-2 text-xs"
                        data-guide="device-revoke"
                      >
                        <FormattedMessage {...messages.revoke} />
                      </Button>
                    )}
                  </Cell>
                </Row>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
