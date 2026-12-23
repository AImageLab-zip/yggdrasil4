/**
 * What a project's pages wait for (spec §8). In a server-encrypted project the server gives the
 * person's identity to their signed-in browser, so nothing is asked; in an end-to-end encrypted one
 * their own keys have to be unlocked first (`KeyGate`). Which of the two it is, the crypto worker
 * decides on the history it verified (`projectIdentityQuery`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, useParams } from "@tanstack/react-router";
import { Button } from "@yggdrasil/ui";
import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { SecondStepCode } from "../auth/SecondStepCode.tsx";
import {
  confirmWithPasskey,
  needsStepUp,
  passAgain,
  type StepUpProof,
  secondStepQuery,
} from "../auth/secondStep.ts";
import { meQuery } from "../auth/session.ts";
import { KEYED, keyStatusQuery, keysQuery, keyWorker } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { isVisitor, projectIdentityQuery, projectQuery, projectsQuery } from "../projects/data.ts";
import { KeyGate } from "./KeyGate.tsx";
import { Unlock } from "./Unlock.tsx";

const messages = defineMessages({
  opening: { id: "projectGate.opening", defaultMessage: "Opening the project…" },
  retry: { id: "projectGate.retry", defaultMessage: "Try again" },
  secondStep: { id: "projectGate.secondStep", defaultMessage: "Confirm it's you" },
  waitingDrafts: {
    id: "projectGate.waitingDrafts",
    defaultMessage:
      "This browser keeps unfinished work of yours in this project from before. Your data password opens it.",
  },
  openDrafts: { id: "projectGate.openDrafts", defaultMessage: "Open it" },
});

export function ProjectGate() {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { projectId = "" } = useParams({ strict: false }) as { projectId?: string };
  const project = useQuery({ ...projectQuery(projectId), enabled: !!projectId });
  const visits = !!project.data && isVisitor(project.data);
  // Not its present state: a page that polls for the project makes it pending again each time.
  const failed = !project.data && project.errorUpdateCount > 0;
  const identity = useQuery({
    ...projectIdentityQuery(projectId),
    enabled: !!projectId && !visits && (!!project.data || failed),
  });
  // An invitee who opens the project's address is let in by the question above: until then the
  // project answers 404.
  const letIn = failed && identity.isSuccess;
  const [readAgain, setReadAgain] = useState<string>();
  useEffect(() => {
    if (!letIn) return;
    void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true });
    void queryClient
      .invalidateQueries({ queryKey: projectQuery(projectId).queryKey })
      .finally(() => setReadAgain(projectId));
  }, [letIn, projectId, queryClient]);

  // The page of somebody who waited to be let in: once the project answers, ask again.
  const readable = !!project.data;
  useEffect(() => {
    if (readable && identity.isError) void identity.refetch();
  }, [readable, projectId]);

  // A visitor needs no identity; a project that does not open is the page's to say.
  if (visits || (failed && identity.isError)) return <Outlet />;
  if (identity.data === "account") return <KeyGate />;
  if (identity.data === "held" && (!failed || readAgain === projectId)) {
    return (
      <>
        <WaitingDrafts projectId={projectId} />
        <Outlet />
      </>
    );
  }
  if (needsStepUp(identity.error)) {
    return <PassSecondStep onPassed={() => void identity.refetch()} />;
  }
  if (identity.isError) {
    return (
      <div
        role="alert"
        className="mx-auto flex max-w-2xl flex-col items-start gap-2 text-sm text-error-fg"
        data-guide="project-gate-failed"
      >
        <p>{errorMessage(intl, identity.error)}</p>
        <Button onPress={() => void identity.refetch()} isPending={identity.isFetching}>
          <RotateCcw aria-hidden />
          <FormattedMessage {...messages.retry} />
        </Button>
      </div>
    );
  }
  return (
    <p role="status" className="mx-auto max-w-2xl text-sm text-fg-muted">
      <FormattedMessage {...messages.opening} />
    </p>
  );
}

/**
 * Whether the gate of the project in the address is open: the workspace then takes the whole window
 * (`shell/Layout.tsx`).
 */
export function useProjectOpen(): boolean {
  const { projectId = "" } = useParams({ strict: false }) as { projectId?: string };
  const project = useQuery({ ...projectQuery(projectId), enabled: false });
  const identity = useQuery({ ...projectIdentityQuery(projectId), enabled: false });
  const keys = useQuery({ ...keyStatusQuery, enabled: false });
  if (project.data && isVisitor(project.data)) return true;
  return identity.data === "held" || (identity.data === "account" && !!keys.data?.unlocked);
}

/** A session from before the second step was turned on, on an admin's project: it is asked once. */
function PassSecondStep({ onPassed }: { onPassed: () => void }) {
  const step = useQuery(secondStepQuery);
  const pass = useMutation({
    mutationFn: async (proof: StepUpProof | "passkey") =>
      passAgain(proof === "passkey" ? { assertion: await confirmWithPasskey() } : proof),
    onSuccess: onPassed,
  });
  if (!step.data) return null;
  return (
    <section className="mx-auto flex max-w-md flex-col gap-4 rounded-panel border border-line bg-surface p-6">
      <h1 className="text-xl font-semibold">
        <FormattedMessage {...messages.secondStep} />
      </h1>
      <SecondStepCode
        authenticator={step.data.authenticator}
        passkey={step.data.passkeys > 0}
        onCode={(code) => pass.mutate({ code })}
        onPasskey={() => pass.mutate("passkey")}
        isPending={pass.isPending && pass.variables !== "passkey"}
        passkeyPending={pass.isPending && pass.variables === "passkey"}
        error={pass.error}
        onChange={pass.reset}
      />
    </section>
  );
}

/**
 * Work this browser kept under the person's own keys, before the server held an identity for them in
 * the project: an upload to resume, a form. Where the browser is remembered it is taken over without
 * a word; elsewhere the data password still opens it, for whoever has it.
 */
function WaitingDrafts({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const [asking, setAsking] = useState(false);
  const waiting = useQuery({
    queryKey: [...KEYED, projectId, "waiting-drafts"],
    queryFn: () => keyWorker().waitingDrafts(projectId),
    enabled: !!me?.hasKeys,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const keys = useQuery({ ...keysQuery(me?.id ?? ""), enabled: waiting.data === true });
  const status = useQuery(keyStatusQuery);
  const unlocked = !!status.data?.unlocked;
  useEffect(() => {
    // Taken over as they are read: read again what was looked for in vain.
    if (asking && unlocked) {
      setAsking(false);
      void queryClient.invalidateQueries({ queryKey: [...KEYED, projectId] });
    }
  }, [asking, unlocked, projectId, queryClient]);
  if (!waiting.data || unlocked || !keys.data) return null;
  if (asking) {
    return (
      <div className="mb-4">
        <Unlock bundle={keys.data} nested />
      </div>
    );
  }
  return (
    <div
      role="note"
      className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-line bg-surface px-3 py-2 text-sm"
      data-guide="waiting-drafts"
    >
      <p className="min-w-0 flex-1 basis-60">
        <FormattedMessage {...messages.waitingDrafts} />
      </p>
      <Button onPress={() => setAsking(true)}>
        <FormattedMessage {...messages.openDrafts} />
      </Button>
    </div>
  );
}
