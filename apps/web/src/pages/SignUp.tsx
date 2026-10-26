/**
 * Public sign-up (spec §9): an email, a proof of work the browser solves (no third-party
 * CAPTCHA), then the emailed code. A new address gets a demo account; one with an account is
 * signed in to it. The layout's welcome form then asks for the profile and the research-use terms.
 * Off unless the instance takes sign-ups (`YGG_PUBLIC_SIGN_UP`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button, Lockup, TextField } from "@yggdrasil/ui";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError, api, unwrap } from "../api/client.ts";
import { instanceQuery } from "../api/instance.ts";
import { solveProof } from "../auth/proofOfWork.ts";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { GuideButton, usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { currentLocale } from "../i18n/index.ts";
import { LanguageButton } from "../i18n/LocaleSwitch.tsx";
import { AboutButton } from "../shell/AboutDialog.tsx";
import { DevelopedBy, InstitutionName } from "../shell/Credit.tsx";
import { LegalLinks } from "../shell/LegalLinks.tsx";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  title: { id: "signUp.title", defaultMessage: "Try the demo" },
  intro: {
    id: "signUp.intro",
    defaultMessage:
      "Create an account with your email: no password, a code is sent there. Next you give your name and affiliation and accept the research-use terms.",
  },
  emailLabel: { id: "signUp.emailLabel", defaultMessage: "Email" },
  sendCode: { id: "signUp.sendCode", defaultMessage: "Send code" },
  checking: {
    id: "signUp.checking",
    defaultMessage: "Checking this browser. It takes a few seconds.",
  },
  codeLabel: { id: "signUp.codeLabel", defaultMessage: "Code" },
  submitCode: { id: "signUp.submitCode", defaultMessage: "Continue" },
  resend: { id: "signUp.resend", defaultMessage: "Send a new code" },
  resent: { id: "signUp.resent", defaultMessage: "New code sent" },
  otherEmail: { id: "signUp.otherEmail", defaultMessage: "Use a different email" },
  closed: {
    id: "signUp.closed",
    defaultMessage: "This installation does not take sign-ups. Ask a project admin to invite you.",
  },
  haveAccount: { id: "signUp.haveAccount", defaultMessage: "Already have an account?" },
  signIn: { id: "signUp.signIn", defaultMessage: "Sign in" },
});

const codeSentMessage = defineMessage<{ email: string }>({
  id: "signUp.codeSent",
  defaultMessage:
    "An 8-digit code is on its way to {email}. It is valid for 10 minutes. If the address already has an account, the code signs you in to it.",
});

const CODE_LENGTH = 8;

function normalizeCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, CODE_LENGTH);
}

/** A fresh challenge, solved: each code request spends one. */
async function proof() {
  const challenge = unwrap(await api.GET("/v1/auth/sign-up/challenge"));
  const solved = await solveProof(challenge);
  // Unsolvable only if the server's challenge is malformed: the server answers proof-invalid.
  return solved ?? { salt: challenge.salt, number: 0, signature: challenge.signature };
}

export function SignUpPage() {
  usePageGuide(TOURS["sign-up"]);
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const instance = useQuery(instanceQuery);
  const open = instance.data?.publicSignUp ?? false;
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");

  const requestCode = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/auth/otp", {
          body: { email, purpose: "sign-up", locale: currentLocale(), proof: await proof() },
        }),
      ),
  });
  const verifyCode = useMutation({
    mutationFn: async (value: string) =>
      unwrap(
        await api.POST("/v1/auth/otp/verify", {
          body: { email, code: value, purpose: "sign-up" },
        }),
      ),
    onSuccess: async (result) => {
      if (result.purpose !== "sign-up") return;
      queryClient.setQueryData(meQuery.queryKey, result.user);
      // The layout asks for the profile and the terms first.
      await navigate({ href: result.user.isSuperadmin ? "/admin" : "/" });
    },
  });

  const onEmail = (event: FormEvent) => {
    event.preventDefault();
    requestCode.mutate(undefined, {
      onSuccess: () => {
        setCode("");
        verifyCode.reset();
        setStep("code");
      },
    });
  };
  const onCode = (event: FormEvent) => {
    event.preventDefault();
    if (code.length === CODE_LENGTH) verifyCode.mutate(code);
  };
  const onCodeChange = (value: string) => {
    const next = normalizeCode(value);
    setCode(next);
    verifyCode.reset();
    if (next.length === CODE_LENGTH && !verifyCode.isPending) verifyCode.mutate(next);
  };
  const resend = () =>
    requestCode.mutate(undefined, {
      onSuccess: () => {
        setCode("");
        verifyCode.reset();
        toasts.add({ title: intl.formatMessage(messages.resent), tone: "ok" }, { timeout: 5000 });
      },
    });

  const closed =
    (instance.isSuccess && !open) ||
    (requestCode.error instanceof ApiError && requestCode.error.slug === "sign-up-closed");

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-fg">
      <main className="flex flex-1 items-start justify-center px-4 pt-[12vh]">
        <div className="flex w-full max-w-sm flex-col gap-6">
          <div className="flex flex-col gap-1">
            <Lockup size="lg" />
            <InstitutionName />
          </div>
          <section className="flex flex-col gap-4 rounded-panel border border-line bg-surface p-6">
            <h1 className="text-xl font-semibold">
              <FormattedMessage {...messages.title} />
            </h1>
            {closed ? (
              <p className="text-sm text-fg-muted" data-guide="sign-up-closed">
                <FormattedMessage {...messages.closed} />
              </p>
            ) : step === "email" ? (
              <Form onSubmit={onEmail} className="flex flex-col gap-3">
                <p className="text-sm text-fg-muted">
                  <FormattedMessage {...messages.intro} />
                </p>
                <TextField
                  label={intl.formatMessage(messages.emailLabel)}
                  type="email"
                  name="email"
                  autoComplete="email"
                  isRequired
                  autoFocus
                  value={email}
                  onChange={setEmail}
                  isInvalid={requestCode.isError}
                  errorMessage={
                    requestCode.isError ? errorMessage(intl, requestCode.error) : undefined
                  }
                  data-guide="sign-up-email"
                />
                <Button
                  type="submit"
                  variant="primary"
                  isPending={requestCode.isPending}
                  isDisabled={!instance.isSuccess}
                >
                  <FormattedMessage {...messages.sendCode} />
                </Button>
                <p role="status" className="text-xs text-fg-muted empty:hidden">
                  {requestCode.isPending ? intl.formatMessage(messages.checking) : null}
                </p>
              </Form>
            ) : (
              <Form onSubmit={onCode} className="flex flex-col gap-3">
                <p className="text-sm text-fg-muted">
                  <FormattedMessage {...codeSentMessage} values={{ email }} />
                </p>
                <TextField
                  label={intl.formatMessage(messages.codeLabel)}
                  name="code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  mono
                  value={code}
                  onChange={onCodeChange}
                  isInvalid={verifyCode.isError}
                  errorMessage={
                    verifyCode.isError ? errorMessage(intl, verifyCode.error) : undefined
                  }
                  data-guide="sign-up-code"
                />
                <Button
                  type="submit"
                  variant="primary"
                  isDisabled={code.length !== CODE_LENGTH}
                  isPending={verifyCode.isPending || verifyCode.isSuccess}
                >
                  <FormattedMessage {...messages.submitCode} />
                </Button>
                <div className="flex flex-wrap justify-between gap-2">
                  <Button variant="ghost" onPress={resend} isPending={requestCode.isPending}>
                    <FormattedMessage {...messages.resend} />
                  </Button>
                  <Button variant="ghost" onPress={() => setStep("email")}>
                    <FormattedMessage {...messages.otherEmail} />
                  </Button>
                </div>
                <p role="alert" className="text-xs text-error-fg empty:hidden">
                  {requestCode.isError ? errorMessage(intl, requestCode.error) : null}
                </p>
              </Form>
            )}
          </section>
          <p className="text-center text-sm text-fg-muted">
            <FormattedMessage {...messages.haveAccount} />{" "}
            <Link
              to="/sign-in"
              className="rounded-control text-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
              data-guide="sign-up-sign-in"
            >
              <FormattedMessage {...messages.signIn} />
            </Link>
          </p>
        </div>
      </main>
      <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2">
        <LegalLinks />
        <DevelopedBy />
        <div className="flex gap-2">
          <LanguageButton guide="sign-up-language" />
          <GuideButton />
          <AboutButton />
        </div>
      </footer>
    </div>
  );
}
