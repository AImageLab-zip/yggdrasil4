"""Smoke check (WP-44, review finding L14): the API sees the address Caddy received.

Run by deploy/smoke.sh in the `client-probe` service of compose.smoke.yml: a container on a
network of its own that reaches Caddy directly, as a client does when the host keeps client
addresses (the install guide's "Client addresses"). It signs in with an email code read from
Mailpit, sending an X-Forwarded-For of its own that Caddy must not pass on, and prints the
coarse network the API recorded for the session. Standard library only.
"""

import http.cookiejar
import json
import os
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request
from typing import Any

APP = os.environ["PROBE_APP_URL"]
EMAIL = os.environ["PROBE_EMAIL"]
MAILPIT = "http://mailpit:8025/api/v1"
SPOOFED = "203.0.113.9"

context = ssl.create_default_context(cafile="/probe/root.crt")
opener = urllib.request.build_opener(
    urllib.request.HTTPSHandler(context=context),
    urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
)


def call(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    # The URLs are the smoke stack's own (https and http only), never input from elsewhere.
    request = urllib.request.Request(  # noqa: S310
        APP + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Origin": APP, "X-Forwarded-For": SPOOFED},
    )
    with opener.open(request, timeout=15) as response:
        raw = response.read()
    return json.loads(raw) if raw else None


def mailpit(path: str) -> Any:
    with urllib.request.urlopen(MAILPIT + path, timeout=15) as response:  # noqa: S310
        return json.loads(response.read())


def read_code() -> str:
    query = urllib.parse.urlencode({"query": f'to:"{EMAIL}"'})
    for _ in range(60):
        found = mailpit(f"/search?{query}")
        if found["messages"]:
            text = mailpit(f"/message/{found['messages'][0]['ID']}")["Text"]
            match = re.search(r"\b(\d{8})\b", text)
            if match:
                return match.group(1)
        time.sleep(0.5)
    sys.exit("client-probe: no code arrived")


call("POST", "/v1/auth/otp", {"email": EMAIL, "purpose": "sign-in"})
call("POST", "/v1/auth/otp/verify", {"email": EMAIL, "purpose": "sign-in", "code": read_code()})
current = next(s for s in call("GET", "/v1/me/sessions") if s["current"])
print(current["ipPrefix"])
