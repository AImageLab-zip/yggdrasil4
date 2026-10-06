"""Authorization sweep (WP-37): every operation of the OpenAPI document by every kind of caller.

``GATES`` is the reviewed contract: what each operation requires. The sweep fails when the
document gains an operation the table does not list, so a new route cannot ship without a
decision. Each operation is then called by every actor, with path IDs that exist where the gate
depends on them (the project) and random ones elsewhere, and an empty or minimal body. The test
checks only the gate: callers without access are refused the way the gate refuses (401, 403, or
404 for non-members, which must not learn that a project exists), and callers with access get
past it (any answer but those refusals; most then fail validation or find no such object).

A second sweep sends every unsafe operation from a foreign origin and without one: only the
processor API (bearer tokens, no cookies) is exempt from the ``Origin`` check.
"""

import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import AsyncExitStack
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

import httpx2
import pytest
from conftest import ClientFactory, CodeReader, NewProject, create_user
from fastapi import FastAPI
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.auth.models import KeySlot, SignInMethod
from ygg_api.auth.models import Session as SessionRow
from ygg_api.projects.authz import Flag, Permission, Role, permissions_of
from ygg_api.projects.models import Membership, MembershipState, Project, ProjectStatus

P = Permission


class Gate(Enum):
    PUBLIC = "public"
    """No session needed (sign-in, health, the request form)."""
    REFRESH = "refresh"
    """The refresh cookie, nothing else."""
    SIGNED_IN = "signed-in"
    """Any session, including a superadmin's before their passkey (`SignedIn`)."""
    USER = "user"
    """A full session (`CurrentAuth`): any active account."""
    CO_MEMBER = "co-member"
    """A full session that shares a project with the user named in the path, where one of the
    two is active: invitees and members awaiting their key see the members (architecture §7)."""
    SUPERADMIN = "superadmin"
    """A superadmin with a passkey session (`Superadmin`)."""
    PROCESSOR = "processor"
    """A processor's bearer token for the processor named in the path; cookies never count."""


ASSET_WRITERS = frozenset({P.DATA_UPLOAD, P.ANNOTATIONS_WRITE})
"""Any of these permissions."""

type GateSpec = Gate | Permission | frozenset[Permission]

GATES: dict[str, GateSpec] = {
    # Instance administration (spec §13).
    "admin_list_instance_chain": Gate.SUPERADMIN,
    "admin_export_chain": Gate.SUPERADMIN,
    "admin_instance_health": Gate.SUPERADMIN,
    "admin_list_requests": Gate.SUPERADMIN,
    "admin_get_request": Gate.SUPERADMIN,
    "admin_approve_request": Gate.SUPERADMIN,
    "admin_ask_for_details": Gate.SUPERADMIN,
    "admin_decline_request": Gate.SUPERADMIN,
    "admin_list_admin_projects": Gate.SUPERADMIN,
    "admin_create_project": Gate.SUPERADMIN,
    "admin_delete_project": Gate.SUPERADMIN,
    "admin_get_admin_project": Gate.SUPERADMIN,
    "admin_list_project_chain": Gate.SUPERADMIN,
    "admin_update_quotas": Gate.SUPERADMIN,
    "admin_change_status": Gate.SUPERADMIN,
    "admin_list_users": Gate.SUPERADMIN,
    "admin_get_user": Gate.SUPERADMIN,
    "admin_reset_user_identity": Gate.SUPERADMIN,
    "admin_change_user_status": Gate.SUPERADMIN,
    # Authentication.
    "auth_logout": Gate.PUBLIC,
    "auth_request_code": Gate.PUBLIC,
    "auth_verify_code": Gate.PUBLIC,
    "auth_start_passkey_sign_in": Gate.PUBLIC,
    "auth_finish_passkey_sign_in": Gate.PUBLIC,
    "auth_refresh": Gate.REFRESH,
    "health_live": Gate.PUBLIC,
    "health_ready": Gate.PUBLIC,
    "requests_instance_info": Gate.PUBLIC,
    "requests_submit_request": Gate.PUBLIC,
    # The account itself.
    "me_get_me": Gate.SIGNED_IN,
    "me_list_passkeys": Gate.SIGNED_IN,
    "me_start_passkey_registration": Gate.SIGNED_IN,
    "me_register_passkey": Gate.SIGNED_IN,
    "me_delete_passkey": Gate.USER,
    "me_list_my_invitations": Gate.USER,
    "me_get_keys": Gate.USER,
    "me_put_keys": Gate.USER,
    "me_list_sessions": Gate.USER,
    "me_revoke_session": Gate.USER,
    "projects_list_projects": Gate.USER,
    "users_get_public_keys": Gate.CO_MEMBER,
    # The processor API (specs/processor/api-v1.md).
    "processor_get_context": Gate.PROCESSOR,
    "processor_get_log": Gate.PROCESSOR,
    "processor_claim": Gate.PROCESSOR,
    "processor_heartbeat": Gate.PROCESSOR,
    "processor_complete": Gate.PROCESSOR,
    "processor_fail": Gate.PROCESSOR,
    "processor_post_logs": Gate.PROCESSOR,
    "processor_post_results": Gate.PROCESSOR,
    "processor_request_uploads": Gate.PROCESSOR,
    "processor_complete_uploads": Gate.PROCESSOR,
    # Projects (spec §2): the permission a member needs.
    "projects_get_project": P.PROJECT_READ,
    "projects_update_project": P.MANIFEST_EDIT,
    "projects_list_log": P.PROJECT_READ,
    "projects_post_genesis": P.MEMBERS_MANAGE,
    "projects_list_project_events": P.PROJECT_READ,
    "projects_declare": P.MANIFEST_EDIT,
    "projects_list_manifests": P.PROJECT_READ,
    "projects_get_manifest": P.PROJECT_READ,
    "projects_publish_manifest": P.MANIFEST_EDIT,
    "projects_list_sites": P.PROJECT_READ,
    "projects_create_site": P.MANIFEST_EDIT,
    "projects_update_site": P.MANIFEST_EDIT,
    "projects_delete_site": P.MANIFEST_EDIT,
    "projects_list_secrets": P.DATA_READ,
    "projects_put_secret": P.MANIFEST_EDIT,
    "members_list_members": P.USAGE_READ,
    "members_invite": P.MEMBERS_MANAGE,
    "members_admit": P.MEMBERS_MANAGE,
    "members_change_role": P.MEMBERS_MANAGE,
    "members_update_member": P.MEMBERS_MANAGE,
    "members_remove": P.MEMBERS_MANAGE,
    "keys_get_wrap": P.DATA_READ,
    "keys_post_epoch": P.MEMBERS_MANAGE,
    "data_list_patients": P.DATA_READ,
    "data_get_patient": P.DATA_READ,
    "data_create_patient": P.DATA_UPLOAD,
    "data_update_patient": P.DATA_UPLOAD,
    "data_delete_patient": P.DATA_UPLOAD,
    "data_list_studies": P.DATA_READ,
    "data_get_study": P.DATA_READ,
    "data_create_study": P.DATA_UPLOAD,
    "data_update_study": P.DATA_UPLOAD,
    "data_delete_study": P.DATA_UPLOAD,
    "data_list_series": P.DATA_READ,
    "data_get_series": P.DATA_READ,
    "data_create_series": P.DATA_UPLOAD,
    "data_update_series": P.DATA_UPLOAD,
    "data_delete_series": P.DATA_UPLOAD,
    "data_list_assets": P.DATA_READ,
    "data_get_asset": P.DATA_READ,
    "data_download_assets": P.DATA_READ,
    # Source slots need data.upload (derived ones annotations.write; the sample body asks for a
    # source asset). Completing and deleting need either, then the one the asset's role names:
    # with no such asset, the sweep sees the first gate only (test_data covers the second).
    "data_request_slots": P.DATA_UPLOAD,
    "data_complete_asset": ASSET_WRITERS,
    "data_delete_asset": ASSET_WRITERS,
    "annotations_list_annotations": P.DATA_READ,
    "annotations_get_annotation": P.DATA_READ,
    "annotations_list_revisions": P.DATA_READ,
    "annotations_get_progress": P.DATA_READ,
    "annotations_get_next": P.ANNOTATIONS_WRITE,
    "annotations_create_annotation": P.ANNOTATIONS_WRITE,
    "annotations_revise_annotation": P.ANNOTATIONS_WRITE,
    "annotations_delete_annotation": P.ANNOTATIONS_WRITE,
    # Accepting needs annotations.review (the sample body accepts); submitting, writing.
    "annotations_set_status": P.ANNOTATIONS_REVIEW,
    "processors_list_processors": P.PROJECT_READ,
    "processors_get_processor": P.PROJECT_READ,
    "processors_register": P.PROCESSORS_MANAGE,
    "processors_rotate_token": P.PROCESSORS_MANAGE,
    "processors_revoke_token": P.PROCESSORS_MANAGE,
    "processors_wrap_key": P.PROCESSORS_MANAGE,
    # Members see the project's jobs (site-scoped); cancelling is the creator's or an admin's,
    # decided on the job row.
    "jobs_list_jobs": P.PROJECT_READ,
    "jobs_get_job": P.PROJECT_READ,
    "jobs_list_job_logs": P.PROJECT_READ,
    "jobs_cancel_job": P.PROJECT_READ,
    "jobs_create_job": P.JOBS_RUN,
}

# Bodies for operations whose handler picks the permission from the body: without one, every
# caller would fail validation before the gate.
SAMPLE_BODIES: dict[str, Callable[[], Any]] = {
    "data_request_slots": lambda: {
        "assets": [
            {
                "id": str(uuid.uuid7()),
                "seriesId": str(uuid.uuid7()),
                "role": "source",
                "size": 1024,
                "sha256": "A" * 43 + "=",
                "encMeta": {"enc": "A" * 64, "epoch": 1, "keyMode": "derived"},
            }
        ]
    },
    "annotations_set_status": lambda: {"status": "accepted", "revision": 1},
}

UNSAFE = frozenset({"post", "put", "patch", "delete"})
NO_SUCH_PROJECT = "No such project."


@dataclass
class Actor:
    name: str
    client: httpx2.AsyncClient
    permissions: frozenset[Permission] = frozenset()
    member: bool = False
    """An active member of the swept project."""
    pending: bool = False
    """Invited, or waiting for the key."""
    session: bool = True
    """Signed in (any session)."""
    full: bool = True
    """A full session (not a superadmin before their passkey)."""
    superadmin: bool = False


@dataclass
class Bench:
    project_id: uuid.UUID
    co_member_id: uuid.UUID
    actors: list[Actor] = field(default_factory=list)


@dataclass(frozen=True)
class Operation:
    id: str
    method: str
    path: str
    body: bool


def operations(app: FastAPI) -> list[Operation]:
    found = []
    for path, items in app.openapi()["paths"].items():
        for method, op in items.items():
            found.append(Operation(op["operationId"], method, path, "requestBody" in op))
    return found


def url_of(op: Operation, bench: Bench) -> str:
    values: dict[str, str] = {"project_id": str(bench.project_id), "name": "deid-uid"}
    if op.id == "users_get_public_keys":
        values["user_id"] = str(bench.co_member_id)
    path = op.path
    while "{" in path:
        start = path.index("{")
        end = path.index("}", start)
        name = path[start + 1 : end]
        value = values.get(name, "1" if name == "version" else str(uuid.uuid7()))
        path = path[:start] + value + path[end + 1 :]
    return path


async def call(client: httpx2.AsyncClient, op: Operation, url: str, **kwargs: Any) -> Any:
    body = SAMPLE_BODIES[op.id]() if op.id in SAMPLE_BODIES else {}
    if op.body:
        kwargs["json"] = body
    return await client.request(op.method.upper(), url, **kwargs)


def refusal(op: Operation, gate: GateSpec, actor: Actor) -> int | None:
    """The status ``actor`` must be refused with, or None when it must get past the gate."""
    if gate is Gate.PUBLIC:
        return None
    if gate is Gate.PROCESSOR:
        return 401  # Cookies never authenticate a processor; no actor holds this one's token.
    if not actor.session:
        return 401
    if gate is Gate.REFRESH:
        return None
    if gate is Gate.SIGNED_IN:
        return None
    if not actor.full:
        return 403  # passkey-required
    if gate is Gate.USER:
        return None
    if gate is Gate.SUPERADMIN:
        return None if actor.superadmin else 403
    if gate is Gate.CO_MEMBER:
        return None if actor.member or actor.pending else 404
    if not actor.member:
        return 404
    needed = gate if isinstance(gate, frozenset) else frozenset({gate})
    return None if needed & actor.permissions else 403


def problem(response: Any) -> str:
    try:
        return str(response.json().get("type", ""))
    except ValueError:
        return ""


def check(op: Operation, gate: GateSpec, actor: Actor, response: Any) -> str | None:
    """None when the answer fits the gate, else what went wrong."""
    expected = refusal(op, gate, actor)
    status = response.status_code
    label = f"{op.method.upper()} {op.id} as {actor.name}: {status} {response.text[:400]}"
    if status >= 500:
        return f"server error: {label}"
    is_project_404 = status == 404 and response.json().get("detail") == NO_SUCH_PROJECT
    if expected is None:
        if status == 401 and gate is not Gate.REFRESH and actor.session:
            return f"refused a signed-in caller: {label}"
        if status == 403 and problem(response) in {
            "urn:ygg:problem:forbidden",
            "urn:ygg:problem:passkey-required",
        }:
            return f"refused an allowed caller: {label}"
        if is_project_404 and not isinstance(gate, Gate):
            return f"hid the project from a member: {label}"
        return None
    if status != expected:
        return f"expected {expected}: {label}"
    if expected == 404 and not isinstance(gate, Gate) and not is_project_404:
        return f"expected 'no such project': {label}"
    return None


async def _session(
    make_client: ClientFactory,
    stack: AsyncExitStack,
    queued_code: CodeReader,
    email: str,
    ip: str,
) -> httpx2.AsyncClient:
    http = await stack.enter_async_context(make_client(ip=ip))
    asked = await http.post("/v1/auth/otp", json={"email": email, "purpose": "sign-in"})
    assert asked.status_code == 202, asked.text
    verified = await http.post(
        "/v1/auth/otp/verify",
        json={"email": email, "purpose": "sign-in", "code": await queued_code(email)},
    )
    assert verified.status_code == 200, verified.text
    return http


@pytest.fixture
async def bench(
    new_project: NewProject,
    make_client: ClientFactory,
    queued_code: CodeReader,
    sessionmaker: async_sessionmaker[AsyncSession],
    superadmin: httpx2.AsyncClient,
) -> AsyncIterator[Bench]:
    setup = await new_project()
    async with sessionmaker() as db:
        project = await db.get_one(Project, setup.id)
        project.status = ProjectStatus.ACTIVE
        # `give_identity` sets a stand-in bundle; a real one always has a slot.
        db.add(KeySlot(user_id=setup.admin_id, id=uuid.uuid7(), kind="recovery", wrapped=b"w"))
        await db.commit()
    bench = Bench(setup.id, setup.admin_id)
    bench.actors.append(Actor("admin", setup.admin, permissions_of(Role.ADMIN, set()), member=True))
    members: list[tuple[str, Role, set[Flag], MembershipState | None]] = [
        ("annotator", Role.ANNOTATOR, set(), MembershipState.ACTIVE),
        ("annotator+flags", Role.ANNOTATOR, set(Flag), MembershipState.ACTIVE),
        ("viewer", Role.VIEWER, set(), MembershipState.ACTIVE),
        ("viewer+export", Role.VIEWER, {Flag.CAN_EXPORT}, MembershipState.ACTIVE),
        ("invited", Role.ADMIN, set(), MembershipState.INVITED),
        ("awaiting-key", Role.ADMIN, set(), MembershipState.AWAITING_KEY),
        ("removed", Role.ADMIN, set(), MembershipState.REMOVED),
        ("outsider", Role.ADMIN, set(), None),
    ]
    async with AsyncExitStack() as stack:
        for index, (name, role, flags, state) in enumerate(members):
            email = f"{name.replace('+', '-')}-{uuid.uuid4().hex[:8]}@example.org"
            user = await create_user(sessionmaker, email)
            if state is not None:
                async with sessionmaker() as db:
                    db.add(
                        Membership(
                            project_id=setup.id,
                            user_id=user.id,
                            role=role,
                            state=state,
                            **{flag.value: True for flag in flags},
                        )
                    )
                    await db.commit()
            http = await _session(make_client, stack, queued_code, email, f"10.37.0.{index + 1}")
            active = state is MembershipState.ACTIVE
            pending = state in (MembershipState.INVITED, MembershipState.AWAITING_KEY)
            granted = permissions_of(role, flags) if active else frozenset()
            bench.actors.append(Actor(name, http, granted, member=active, pending=pending))

        bench.actors.append(Actor("superadmin", superadmin, superadmin=True))
        # A superadmin who signed in by email only: may only register a passkey.
        email = f"root-otp-{uuid.uuid4().hex[:8]}@example.org"
        user = await create_user(sessionmaker, email, is_superadmin=True)
        http = await _session(make_client, stack, queued_code, email, "10.37.1.1")
        async with sessionmaker() as db:
            rows = await db.execute(
                update(SessionRow)
                .where(SessionRow.user_id == user.id)
                .values(method=SignInMethod.OTP)
                .returning(SessionRow.id)
            )
            assert rows.all()
            await db.commit()
        bench.actors.append(Actor("superadmin-otp", http, full=False, superadmin=True))
        bench.actors.append(
            Actor("anonymous", await stack.enter_async_context(make_client()), session=False)
        )
        bearer = await stack.enter_async_context(make_client())
        bearer.headers["Authorization"] = "Bearer yggp_" + "A" * 43
        bench.actors.append(Actor("bearer-token", bearer, session=False))
        yield bench


def test_every_operation_has_a_gate(app: FastAPI) -> None:
    listed = {op.id for op in operations(app)}
    assert listed - set(GATES) == set(), "operations without a reviewed gate"
    assert set(GATES) - listed == set(), "gates of operations that no longer exist"
    assert set(SAMPLE_BODIES) <= listed


async def test_every_operation_by_every_actor(
    app: FastAPI, bench: Bench, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    problems: list[str] = []
    calls = 0
    # Logging out ends the caller's session: last, and once per actor.
    ops = sorted(operations(app), key=lambda op: op.id == "auth_logout")
    for op in ops:
        gate = GATES[op.id]
        for actor in bench.actors:
            response = await call(actor.client, op, url_of(op, bench))
            calls += 1
            if (found := check(op, gate, actor, response)) is not None:
                problems.append(found)
    assert problems == [], "\n".join(problems)
    assert calls == len(ops) * len(bench.actors)
    # Nothing the sweep sent changed the project's standing.
    async with sessionmaker() as db:
        project = await db.get_one(Project, bench.project_id)
        assert project.status is ProjectStatus.ACTIVE


async def test_unsafe_operations_need_the_web_origin(
    app: FastAPI, make_client: ClientFactory, bench: Bench
) -> None:
    problems: list[str] = []
    admin = bench.actors[0]
    async with (
        make_client(origin="https://evil.example") as foreign,
        make_client(origin=None) as bare,
    ):
        # The admin's cookies, sent cross-site (as a forged form or fetch would carry them).
        for client in (foreign, bare):
            client.cookies = admin.client.cookies
        for op in operations(app):
            if op.method not in UNSAFE:
                continue
            for client in (foreign, bare):
                response = await call(client, op, url_of(op, bench))
                expected: tuple[int, str | None]
                if op.path.startswith("/v1/processors/"):
                    expected = (401, None)
                else:
                    expected = (403, "urn:ygg:problem:origin-not-allowed")
                got = (response.status_code, problem(response) if expected[1] else None)
                if got != expected:
                    origin = client.headers.get("Origin", "no Origin")
                    problems.append(f"{op.id} from {origin}: {response.status_code}")
    assert problems == [], "\n".join(problems)
