/**
 * The server's email rule (`ygg_api.auth.users.normalize_email`), so that the invite form names a
 * malformed address before anything is signed: trimmed and lower-cased, a dot-atom local part of
 * at most 64 characters, a host name of at least two labels whose last is not all digits, at most
 * 254 characters in all.
 */
const ATEXT = "[a-z0-9!#$%&'*+/=?^_`{|}~-]";
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const EMAIL = new RegExp(`^(${ATEXT}+(?:\\.${ATEXT}+)*)@(${LABEL}(?:\\.${LABEL})+)$`);

/** The address as the server stores it, or null when the server would refuse it. */
export function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  const match = EMAIL.exec(email);
  if (!match || email.length > 254) return null;
  const [, local = "", domain = ""] = match;
  if (local.length > 64 || /^\d+$/.test(domain.slice(domain.lastIndexOf(".") + 1))) return null;
  return email;
}
