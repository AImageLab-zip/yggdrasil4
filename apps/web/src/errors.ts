import { RpcError } from "@yggdrasil/plugin-api/rpc";
import { defineMessage, defineMessages, type IntlShape } from "react-intl";
import { ApiError } from "./api/client.ts";
import { ProcessorTrustError } from "./processors/descriptor.ts";

const messages = defineMessages({
  registrationRefused: {
    id: "errors.processorRegistrationRefused",
    defaultMessage:
      "The manifest entry does not fit the descriptor file (access, trigger or outputs). Nothing was signed.",
  },
  confirmationRequired: {
    id: "errors.processorConfirmationRequired",
    defaultMessage: "Confirm that this processor receives the project key first.",
  },
  servedMismatch: {
    id: "errors.processorServedMismatch",
    defaultMessage:
      "The server's copy of the registration is not the one signed. No key was shared; remove the processor.",
  },
  descriptorUnverified: {
    id: "errors.processorDescriptorUnverified",
    defaultMessage:
      "This processor's descriptor does not match the one an admin signed, or cannot be checked. It cannot run.",
  },
  targetRefused: {
    id: "errors.processorTargetRefused",
    defaultMessage:
      "The processor's signed descriptor does not take this item (its level or modality). Nothing was granted.",
  },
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
  passkeySessionRequired: {
    id: "errors.passkeySessionRequired",
    defaultMessage: "Sign in with a passkey that unlocks your keys to delete passkeys.",
  },
  passkeyCancelled: {
    id: "errors.passkeyCancelled",
    defaultMessage: "The passkey prompt was cancelled or timed out.",
  },
  manifestMismatch: {
    id: "errors.manifestMismatch",
    defaultMessage:
      "The server's manifest is not the version the project's log records. Reload the page; if this persists, tell the project admin.",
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
  epochBehind: {
    id: "errors.epochBehind",
    defaultMessage:
      "This project's key changed, but the server has not shown this browser the change yet. Nothing is saved to the server under the old key; your work stays on this device until the change arrives.",
  },
  rotationPending: {
    id: "errors.rotationPending",
    defaultMessage:
      "This project's signed history shows a removal without the key rotation it requires, so nothing new is encrypted. Tell a project admin.",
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
  verificationInvalid: {
    id: "errors.verificationInvalid",
    defaultMessage: "The email verification expired or was already used. Verify the address again.",
  },
  requestsClosed: {
    id: "errors.requestsClosed",
    defaultMessage: "This instance does not take project requests.",
  },
  signUpClosed: {
    id: "errors.signUpClosed",
    defaultMessage: "This instance does not take sign-ups.",
  },
  proofInvalid: {
    id: "errors.proofInvalid",
    defaultMessage: "The browser check expired or failed. Send the code again.",
  },
  slugTaken: { id: "errors.slugTaken", defaultMessage: "Another project uses this slug." },
  termsOutdated: {
    id: "errors.termsOutdated",
    defaultMessage: "The research-use terms changed meanwhile. Reload the page to read them.",
  },
  requesterSuspended: {
    id: "errors.requesterSuspended",
    defaultMessage: "The requester's account is suspended. Reinstate it first.",
  },
  requestClosed: {
    id: "errors.requestClosed",
    defaultMessage: "This request was already approved or declined.",
  },
  ownAccount: {
    id: "errors.ownAccount",
    defaultMessage: "You cannot change the status of your own account.",
  },
  lastAdmin: {
    id: "errors.lastAdmin",
    defaultMessage:
      "This account is the only admin of a project. Add another admin to it first: nobody else could confirm the new keys.",
  },
  keysChanged: {
    id: "errors.keysChanged",
    defaultMessage: "Your keys changed in another tab or device meanwhile. Try again.",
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

const catalogMessages = defineMessages({
  duplicate: {
    id: "errors.catalogDuplicate",
    defaultMessage: "The catalog already offers this descriptor file.",
  },
  withdrawn: {
    id: "errors.catalogWithdrawn",
    defaultMessage: "This entry is withdrawn and can no longer change.",
  },
  descriptorInvalid: {
    id: "errors.descriptorInvalid",
    defaultMessage: "Not a valid processor descriptor.",
  },
});

const pluginMessages = defineMessages({
  invalid: { id: "errors.pluginInvalid", defaultMessage: "Not a valid plugin package." },
  integrity: {
    id: "errors.pluginIntegrity",
    defaultMessage: "The module does not match the package manifest's integrity.",
  },
  duplicate: {
    id: "errors.pluginDuplicate",
    defaultMessage: "The catalog already holds this version of the plugin.",
  },
  conflict: {
    id: "errors.pluginConflict",
    defaultMessage: "Another enabled plugin already provides one of its plugins.",
  },
  enabled: {
    id: "errors.pluginEnabled",
    defaultMessage: "Disable the plugin before removing it.",
  },
});

const pixelMessages = defineMessages({
  mask: {
    id: "errors.pixelMask",
    defaultMessage:
      "The masks cannot be applied to these files without converting them. Convert the files, or remove the series' masks.",
  },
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
      case "passkey-session-required":
        return intl.formatMessage(messages.passkeySessionRequired);
      case "confirmation-mismatch":
        return intl.formatMessage(messages.confirmationMismatch);
      case "status-transition":
        return intl.formatMessage(messages.statusTransition);
      case "verification-invalid":
        return intl.formatMessage(messages.verificationInvalid);
      case "requests-closed":
        return intl.formatMessage(messages.requestsClosed);
      case "sign-up-closed":
        return intl.formatMessage(messages.signUpClosed);
      case "proof-invalid":
        return intl.formatMessage(messages.proofInvalid);
      case "slug-taken":
        return intl.formatMessage(messages.slugTaken);
      case "terms-outdated":
        return intl.formatMessage(messages.termsOutdated);
      case "keys-changed":
        return intl.formatMessage(messages.keysChanged);
      case "last-admin":
        return intl.formatMessage(messages.lastAdmin);
      case "requester-suspended":
        return intl.formatMessage(messages.requesterSuspended);
      case "request-closed":
        return intl.formatMessage(messages.requestClosed);
      case "own-account":
        return intl.formatMessage(messages.ownAccount);
      case "catalog-duplicate":
        return intl.formatMessage(catalogMessages.duplicate);
      case "catalog-withdrawn":
        return intl.formatMessage(catalogMessages.withdrawn);
      case "descriptor-invalid":
        return intl.formatMessage(catalogMessages.descriptorInvalid);
      case "plugin-invalid":
        return intl.formatMessage(pluginMessages.invalid);
      case "plugin-integrity":
        return intl.formatMessage(pluginMessages.integrity);
      case "plugin-duplicate":
        return intl.formatMessage(pluginMessages.duplicate);
      case "plugin-conflict":
        return intl.formatMessage(pluginMessages.conflict);
      case "plugin-enabled":
        return intl.formatMessage(pluginMessages.enabled);
      default:
        return intl.formatMessage(unexpectedMessage, { detail: error.message });
    }
  }
  if (error instanceof ProcessorTrustError) {
    return intl.formatMessage(
      {
        "registration-refused": messages.registrationRefused,
        "confirmation-required": messages.confirmationRequired,
        "served-mismatch": messages.servedMismatch,
        "descriptor-unverified": messages.descriptorUnverified,
        "target-refused": messages.targetRefused,
      }[error.code],
    );
  }
  if (error instanceof RpcError) {
    if (error.code === "locked") return intl.formatMessage(messages.keysLocked);
    if (error.code === "no-matching-slot") return intl.formatMessage(messages.passkeyCannotUnlock);
    if (error.code === "log-alert") return intl.formatMessage(messages.logAlert);
    if (error.code === "no-epoch-key") return intl.formatMessage(messages.noEpochKey);
    if (error.code === "rotation-pending") return intl.formatMessage(messages.rotationPending);
    if (error.code === "epoch-behind") return intl.formatMessage(messages.epochBehind);
    if (error.code === "manifest-mismatch") return intl.formatMessage(messages.manifestMismatch);
    if (error.code === "mask") return intl.formatMessage(pixelMessages.mask);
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
