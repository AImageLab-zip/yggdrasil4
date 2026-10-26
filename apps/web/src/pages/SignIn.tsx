import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Button, Lockup, TextField } from "@yggdrasil/ui";
import { KeyRound } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, type Me, unwrap } from "../api/client.ts";
import { instanceQuery } from "../api/instance.ts";
import { meQuery, signInWithPasskey } from "../auth/session.ts";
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
  title: { id: "signIn.title", defaultMessage: "Sign in" },
  emailLabel: { id: "signIn.emailLabel", defaultMessage: "Email" },
  sendCode: { id: "signIn.sendCode", defaultMessage: "Send code" },
  or: { id: "signIn.or", defaultMessage: "or" },
  passkey: { id: "signIn.passkey", defaultMessage: "Sign in with passkey" },
  codeLabel: { id: "signIn.codeLabel", defaultMessage: "Code" },
  submitCode: { id: "signIn.submitCode", defaultMessage: "Sign in" },
  resend: { id: "signIn.resend", defaultMessage: "Send a new code" },
  resent: { id: "signIn.resent", defaultMessage: "New code sent" },
  otherEmail: { id: "signIn.otherEmail", defaultMessage: "Use a different email" },
  noProject: { id: "signIn.noProject", defaultMessage: "Need a project space?" },
  request: { id: "signIn.request", defaultMessage: "Request a project" },
  noAccount: { id: "signIn.noAccount", defaultMessage: "No account yet?" },
  signUp: { id: "signIn.signUp", defaultMessage: "Try the demo" },
});

const codeSentMessage = defineMessage<{ email: string }>({
  id: "signIn.codeSent",
  defaultMessage:
    "If {email} has an account, an 8-digit code is on its way. It is valid for 10 minutes.",
});

const CODE_LENGTH = 8;

/** Keeps the digits of a typed or pasted code: "1234 5678", "1234-5678" → "12345678". */
function normalizeCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, CODE_LENGTH);
}

export function SignInPage() {
  usePageGuide(TOURS["sign-in"]);
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { redirect } = useSearch({ from: "/sign-in" });
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  // Installations that take no project requests hide the form (YGG_PROJECT_REQUESTS).
  const instance = useQuery(instanceQuery).data;
  const requests = instance?.projectRequests ?? false;
  // Installations that take sign-ups offer them (YGG_PUBLIC_SIGN_UP).
  const signUp = instance?.publicSignUp ?? false;

  const finish = async (me: Me) => {
    queryClient.setQueryData(meQuery.queryKey, me);
    // A superadmin's start page is the console.
    await navigate({ href: redirect ?? (me.isSuperadmin ? "/admin" : "/") });
  };

  const requestCode = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/auth/otp", {
          body: { email, purpose: "sign-in", locale: currentLocale() },
        }),
      ),
  });
  const verifyCode = useMutation({
    mutationFn: async (value: string) =>
      unwrap(
        await api.POST("/v1/auth/otp/verify", {
          body: { email, code: value, purpose: "sign-in" },
        }),
      ),
    onSuccess: async (result) => {
      if (result.purpose === "sign-in") await finish(result.user);
    },
  });
  const passkey = useMutation({ mutationFn: signInWithPasskey, onSuccess: finish });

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
    // A pasted or completed code submits itself.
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

            {step === "email" ? (
              <>
                <Form onSubmit={onEmail} className="flex flex-col gap-3">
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
                    data-guide="sign-in-email"
                  />
                  <Button type="submit" variant="primary" isPending={requestCode.isPending}>
                    <FormattedMessage {...messages.sendCode} />
                  </Button>
                </Form>
                <div className="flex items-center gap-3 text-xs text-fg-muted">
                  <span className="h-px flex-1 bg-line" />
                  <FormattedMessage {...messages.or} />
                  <span className="h-px flex-1 bg-line" />
                </div>
                <Button
                  onPress={() => passkey.mutate()}
                  isPending={passkey.isPending}
                  data-guide="sign-in-passkey"
                >
                  <KeyRound aria-hidden />
                  <FormattedMessage {...messages.passkey} />
                </Button>
                <p role="alert" className="text-xs text-error-fg empty:hidden">
                  {passkey.isError ? errorMessage(intl, passkey.error) : null}
                </p>
              </>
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
                  data-guide="sign-in-code"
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
          {signUp && (
            <p className="text-center text-sm text-fg-muted">
              <FormattedMessage {...messages.noAccount} />{" "}
              <Link
                to="/sign-up"
                className="rounded-control text-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
                data-guide="sign-in-sign-up"
              >
                <FormattedMessage {...messages.signUp} />
              </Link>
            </p>
          )}
          {requests && (
            <p className="text-center text-sm text-fg-muted">
              <FormattedMessage {...messages.noProject} />{" "}
              <Link
                to="/request"
                className="rounded-control text-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
                data-guide="sign-in-request"
              >
                <FormattedMessage {...messages.request} />
              </Link>
            </p>
          )}
        </div>
      </main>
      <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2">
        <LegalLinks />
        <DevelopedBy />
        <div className="flex gap-2">
          <LanguageButton guide="sign-in-language" />
          <GuideButton />
          <AboutButton />
        </div>
      </footer>
    </div>
  );
}
