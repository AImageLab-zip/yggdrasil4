import { RpcError } from "@yggdrasil/plugin-api/rpc";
import { defineMessage, defineMessages, type IntlShape } from "react-intl";
import { ApiError } from "./api/client.ts";

const messages = defineMessages({
  otpInvalid: {
    id: "errors.otpInvalid",
    defaultMessage:
      "Wrong or expired code. Codes last 10 minutes and allow 5 attempts; request a new one if needed.",
  },
  rateLimitedNoDelay: {
    id: "errors.rateLimitedNoDelay",
    defaultMessage: "Too many attempts. Try again later.",
  },
  accountSuspended: { id: "errors.accountSuspended", defaultMessage: "This account is suspended." },
  passkeyRequired: {
    id: "errors.passkeyRequired",
    defaultMessage: "Superadmins sign in with a passkey.",
  },
  passkeyInvalid: {
    id: "errors.passkeyInvalid",
    defaultMessage: "The passkey was not accepted. Try again.",
  },
  passkeyExists: {
    id: "errors.passkeyExists",
    defaultMessage: "This passkey is already registered.",
  },
  passkeyCancelled: {
    id: "errors.passkeyCancelled",
    defaultMessage: "The passkey prompt was cancelled or timed out.",
  },
  keysLocked: {
    id: "errors.keysLocked",
    defaultMessage: "Your keys are locked. Unlock them and try again.",
  },
  passkeyCannotUnlock: {
    id: "errors.passkeyCannotUnlock",
    defaultMessage: "This passkey does not unlock your keys.",
  },
  logAlert: {
    id: "errors.logAlert",
    defaultMessage:
      "This project's signed history changed in a way this browser does not accept. Its keys stay blocked here.",
  },
  verification: {
    id: "errors.verification",
    defaultMessage:
      "Verification failed: the data does not match this project's signed history or keys.",
  },
  noEpochKey: {
    id: "errors.noEpochKey",
    defaultMessage: "Your app holds no project key for this data yet.",
  },
  confirmationMismatch: {
    id: "errors.confirmationMismatch",
    defaultMessage: "The typed slug does not match the project's.",
  },
  statusTransition: {
    id: "errors.statusTransition",
    defaultMessage: "The project's status changed meanwhile; this change no longer applies.",
  },
  network: {
    id: "errors.network",
    defaultMessage: "The server is unreachable. Check the connection.",
  },
});

const rateLimitedMessage = defineMessage<{ minutes: number }>({
  id: "errors.rateLimited",
  defaultMessage:
    "Too many attempts. Try again in {minutes, plural, one {# minute} other {# minutes}}.",
});

const unexpectedMessage = defineMessage<{ detail: string }>({
  id: "errors.unexpected",
  defaultMessage: "Something went wrong ({detail}).",
});

/** A short, literal sentence for an error from an API call or a WebAuthn ceremony. */
export function errorMessage(intl: IntlShape, error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.slug) {
      case "otp-invalid":
        return intl.formatMessage(messages.otpInvalid);
      case "rate-limited":
        return error.retryAfterSeconds
          ? intl.formatMessage(rateLimitedMessage, {
              minutes: Math.ceil(error.retryAfterSeconds / 60),
            })
          : intl.formatMessage(messages.rateLimitedNoDelay);
      case "account-suspended":
        return intl.formatMessage(messages.accountSuspended);
      case "passkey-required":
        return intl.formatMessage(messages.passkeyRequired);
      case "passkey-invalid":
        return intl.formatMessage(messages.passkeyInvalid);
      case "passkey-exists":
        return intl.formatMessage(messages.passkeyExists);
      case "confirmation-mismatch":
        return intl.formatMessage(messages.confirmationMismatch);
      case "status-transition":
        return intl.formatMessage(messages.statusTransition);
      default:
        return intl.formatMessage(unexpectedMessage, { detail: error.message });
    }
  }
  if (error instanceof RpcError) {
    if (error.code === "locked") return intl.formatMessage(messages.keysLocked);
    if (error.code === "no-matching-slot") return intl.formatMessage(messages.passkeyCannotUnlock);
    if (error.code === "log-alert") return intl.formatMessage(messages.logAlert);
    if (error.code === "no-epoch-key") return intl.formatMessage(messages.noEpochKey);
    if (["rejected", "malformed", "authentication-failed"].includes(error.code)) {
      return intl.formatMessage(messages.verification);
    }
    return intl.formatMessage(unexpectedMessage, { detail: error.message });
  }
  if (error instanceof Error) {
    // WebAuthn: NotAllowedError when the user cancels or the prompt times out;
    // InvalidStateError when the authenticator already holds a passkey for this account.
    if (error.name === "NotAllowedError" || error.name === "AbortError") {
      return intl.formatMessage(messages.passkeyCancelled);
    }
    if (error.name === "InvalidStateError") return intl.formatMessage(messages.passkeyExists);
    if (error instanceof TypeError) return intl.formatMessage(messages.network);
    return intl.formatMessage(unexpectedMessage, { detail: error.message });
  }
  return intl.formatMessage(unexpectedMessage, { detail: String(error) });
}
