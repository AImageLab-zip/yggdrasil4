"""Instance administration for superadmins (spec §13): usage, health, actions, purges, audit
export and metrics.

Everything here reads the plaintext metadata of spec §4 only. No route returns a project's
ciphertext (encrypted metadata, payloads, texts, reasons, wraps or grants), so a superadmin
who is not a member of a project learns its sizes, counts and timing, never its content.
"""
