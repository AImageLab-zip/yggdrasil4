"""Members' identities the server holds in server-encrypted projects (``projects.identities``): who
gets which, the move from the account's keys, what goes on working through it, and that none of it
reaches an end-to-end encrypted project."""

import asyncio
import base64
import logging
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx2
import pytest
from conftest import WEB_ORIGIN, ClientFactory, CodeReader, NewProject, SignIn, give_identity
from held import ask_identity, before_the_move, held_identity
from nacl.public import PrivateKey
from pydantic import SecretStr
from signing import Identity, b64, register
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_auth_keys import identity_keys
from test_auth_passkeys import passkey_sign_in
from test_auth_passkeys import register as register_passkey
from test_members import Keyring, Member, audit_actions, new_email, open_wrap, replay
from test_projects import problem_type
from test_second_step import emailed, set_up, totp
from test_server_admin import join_server, server_project, start_over
from webauthn_soft import SoftAuthenticator

from ygg_api import admin
from ygg_api.annotations.models import TargetKind
from ygg_api.annotations.service import MemberSignature, Payload, Target, check_member_signature
from ygg_api.auth.models import Session as SessionRow
from ygg_api.auth.models import User
from ygg_api.errors import ProblemError
from ygg_api.projects import escrow, log
from ygg_api.projects.models import Membership, Project
from ygg_api.settings import Settings
from yggdrasil_processor.crypto import (
    AnnotationSignature,
    BoundContext,
    Record,
    Ygg1Error,
    seal_key,
    sign_annotation,
    sign_record,
    verify_annotation,
)

ANNOTATION, SERIES = str(uuid.uuid7()), str(uuid.uuid7())
type Sessions = async_sessionmaker[AsyncSession]


async def invite(ring: Keyring, sign_in: SignIn, role: str = "annotator") -> Member:
    """Someone with an account and no keys of their own, invited."""
    email = new_email()
    http, body = await sign_in(email)
    response, invitation_id = await ring.invite(email, role)
    assert response.status_code == 201, response.text
    await ring.resync()
    return Member(http, uuid.UUID(body["user"]["id"]), email, Identity(), invitation_id)


async def with_own_keys(
    ring: Keyring, sign_in: SignIn, sessionmaker: Sessions, role: str = "annotator"
) -> Member:
    """A member as the upgrade finds everybody: their account's own keys in the log."""
    member = await invite(ring, sign_in, role)
    member.identity = await give_identity(sessionmaker, member.id)
    register(member.http, member.id, member.identity)
    await before_the_move(ring, member, sessionmaker)
    return member


async def set_user(sessionmaker: Sessions, user_id: uuid.UUID, **values: Any) -> None:
    async with sessionmaker() as db:
        await db.execute(update(User).where(User.id == user_id).values(**values))
        await db.commit()


async def set_session(sessionmaker: Sessions, user_id: uuid.UUID, passed: datetime | None) -> None:
    async with sessionmaker() as db:
        await db.execute(
            update(SessionRow).where(SessionRow.user_id == user_id).values(second_step_at=passed)
        )
        await db.commit()


async def wrap(http: httpx2.AsyncClient, url: str, *, held: bool) -> dict[str, Any]:
    response = await http.get(f"{url}/wrap", params={"held": held})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def signature(ring: Keyring, root: bytes, member: Member, key: Identity, epoch: int) -> Any:
    signed = AnnotationSignature(
        root,
        str(member.id),
        str(member.id),
        ANNOTATION,
        1,
        epoch,
        BoundContext.annotation_payload(str(ring.setup.id), "series", SERIES, "finding@1"),
        None,
        (),
        b"payload",
    )
    return signed, sign_annotation(bytes(key.signing), signed)


# --- Who gets an identity -------------------------------------------------------------------------


@pytest.mark.parametrize("role", ["admin", "annotator", "viewer"])
async def test_an_invitee_needs_no_keys_and_no_password(
    new_project: NewProject, sign_in: SignIn, role: str
) -> None:
    ring = await server_project(new_project)
    await join_server(ring)
    member = await invite(ring, sign_in, role)
    held = await held_identity(member.http, ring.url)
    assert held is not None
    state = await replay(member.http, ring.url)
    bound = state.members[str(member.id)]
    assert (bound.role, bound.x25519, bound.ed25519) == (role, held.x25519, held.ed25519)
    keys = open_wrap(ring.setup.id, held, await wrap(member.http, ring.url, held=True), state)
    assert keys[ring.epoch].private_key == bytes(ring.epochs[ring.epoch])
    me = (await member.http.get("/v1/me")).json()
    assert (me["hasKeys"], me["needsOwnKeys"]) == (False, False)
    # The members' list names the keys the log does.
    [listed] = [
        m
        for m in (await ring.admin.get(f"{ring.url}/members")).json()
        if m["userId"] == str(member.id)
    ]
    assert base64.b64decode(listed["keys"]["ed25519"]) == held.ed25519


async def test_an_invitee_without_an_account_is_in_at_their_first_sign_in(
    new_project: NewProject, sign_in: SignIn
) -> None:
    ring = await server_project(new_project)
    await join_server(ring)
    email = new_email()
    response, _ = await ring.invite(email, "annotator")
    assert response.json()["state"] == "invited"
    http, _ = await sign_in(email)
    # Their projects page lets them in, or the project's own address.
    assert (await http.get("/v1/me/invitations")).json() == []
    assert (await http.get(ring.url)).status_code == 200
    await ring.resync()
    email = new_email()
    await ring.invite(email, "viewer")
    http, _ = await sign_in(email)
    assert await held_identity(http, ring.url) is not None


async def test_each_person_project_and_joining_has_an_identity_of_its_own(
    new_project: NewProject, sign_in: SignIn
) -> None:
    ring = await server_project(new_project)
    await join_server(ring)
    one, other = await invite(ring, sign_in), await invite(ring, sign_in)
    second = await server_project(new_project)
    await join_server(second)
    response, _ = await second.invite(one.email, "annotator")
    assert response.json()["state"] == "active", response.text
    seen = set()
    for member, url in ((one, ring.url), (other, ring.url), (one, second.url)):
        held = await held_identity(member.http, url)
        assert held is not None
        # The same every time it is asked for, and on every browser.
        again = await held_identity(member.http, url)
        assert again is not None and again.ed25519 == held.ed25519
        seen.add(held.ed25519)
    # Removed: nothing any more. Invited again: another one.
    await ring.resync()
    removal = ring.sign("removal", subjectId=str(one.id))
    removed = await ring.admin.post(f"{ring.url}/removals", json={"record": removal})
    assert removed.status_code == 200, removed.text
    assert (await ask_identity(one.http, ring.url)).status_code == 404
    response, _ = await ring.invite(one.email, "annotator")
    assert response.json()["state"] == "active", response.text
    back = await held_identity(one.http, ring.url)
    assert back is not None
    assert len(seen | {back.ed25519}) == 4


async def test_it_is_handed_to_the_member_alone_sealed_to_the_key_they_sent(
    new_project: NewProject,
    sign_in: SignIn,
    superadmin: httpx2.AsyncClient,
    sessionmaker: Sessions,
    settings: Settings,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("DEBUG")
    ring = await server_project(new_project)
    await join_server(ring)
    member = await invite(ring, sign_in)
    outsider, _ = await sign_in()
    for http in (outsider, superadmin):
        assert (await ask_identity(http, ring.url)).status_code == 404
    answer = await ask_identity(member.http, ring.url)
    assert answer.status_code == 200, answer.text
    async with sessionmaker() as db:
        row = await db.get_one(Membership, (ring.setup.id, member.id))
        held = escrow.member_identity(settings, row)
    assert held is not None
    secrets = (held.x25519_private, held.ed25519_seed)
    for secret in secrets:
        for told in (b64(secret), secret.hex()):
            assert told not in answer.text
            assert told not in caplog.text
    # Derived, never stored: no table holds either half.
    async with sessionmaker() as db:
        rows = [r for (r,) in await db.execute(select(Membership))]
    stored = b"".join(value for r in rows for value in vars(r).values() if isinstance(value, bytes))
    assert not any(secret in stored for secret in secrets)


# --- The move -------------------------------------------------------------------------------------


async def test_an_annotator_moves_the_first_time_their_app_asks_and_loses_nothing(
    new_project: NewProject, sign_in: SignIn, sessionmaker: Sessions
) -> None:
    ring = await server_project(new_project)
    await join_server(ring)
    member = await with_own_keys(ring, sign_in, sessionmaker)
    own = member.identity
    before = await ring.state()
    signed, by_own = signature(ring, before.root, member, own, ring.epoch)
    verify_annotation(before, signed, by_own)

    held = await held_identity(member.http, ring.url)
    assert held is not None and held.ed25519 != own.ed25519
    state = await ring.state()
    assert state.members[str(member.id)].ed25519 == held.ed25519
    # One record, no new project key, and what they signed before still verifies as theirs.
    assert (state.head_seq, state.epoch) == (before.head_seq + 1, before.epoch)
    verify_annotation(state, signed, by_own)
    signed, by_held = signature(ring, state.root, member, held, ring.epoch)
    verify_annotation(state, signed, by_held)
    assert "member.key" in await audit_actions(ring.admin, ring.url)

    # A tab still open on the old app, and an older `ygg`: they read on with the account's keys,
    # and what they sign before the project's key changes is still theirs.
    legacy = open_wrap(ring.setup.id, own, await wrap(member.http, ring.url, held=False), state)
    assert legacy[ring.epoch].private_key == bytes(ring.epochs[ring.epoch])
    keys = open_wrap(ring.setup.id, held, await wrap(member.http, ring.url, held=True), state)
    assert keys[ring.epoch].private_key == bytes(ring.epochs[ring.epoch])
    assert await admits(sessionmaker, ring, member, own, state.root)
    assert await admits(sessionmaker, ring, member, held, state.root)
    # Asked again, nothing is signed again.
    await held_identity(member.http, ring.url)
    assert (await ring.state()).head_seq == state.head_seq

    # The account's keys start over: nothing here went by them any more.
    _, started = await start_over(member.http, member.id, sessionmaker)
    assert started.status_code == 200, started.text
    again = await held_identity(member.http, ring.url)
    assert again is not None and again.ed25519 == held.ed25519
    # The way for old apps is for the keys they had: not for keys somebody just made, who might hold
    # no more than an old session.
    refused = await member.http.get(f"{ring.url}/wrap")
    assert (refused.status_code, problem_type(refused)) == (404, "no-wrap")


async def test_after_the_projects_key_changed_an_old_tab_can_no_longer_sign(
    new_project: NewProject, sign_in: SignIn, sessionmaker: Sessions
) -> None:
    """The one thing an old tab loses: the server refuses what it signs, so it stays in the
    tab's draft, which the reloaded app opens and signs anew."""
    ring = await server_project(new_project)
    await join_server(ring)
    member = await with_own_keys(ring, sign_in, sessionmaker)
    own = member.identity
    held = await held_identity(member.http, ring.url)
    assert held is not None
    await ring.resync()
    ring.recipients[member.id] = held.x25519
    ring.recipients.pop(ring.setup.id, None)
    state = await ring.state()
    ring.recipients = {uuid.UUID(m): entry.x25519 for m, entry in state.members.items()}
    rotation = ring.rotation()
    assert state.escrow is not None
    rotation["escrow"] = b64(_bound(ring, state.escrow, bytes(ring.epochs[ring.epoch]), state.root))
    rotated = await ring.admin.post(f"{ring.url}/epochs", json=rotation)
    assert rotated.status_code == 201, rotated.text
    state = await ring.state()
    signed, by_own = signature(ring, state.root, member, own, ring.epoch)
    with pytest.raises(Ygg1Error):
        verify_annotation(state, signed, by_own)
    # Their identity goes on: the new key is wrapped to it as to everyone's.
    keys = open_wrap(ring.setup.id, held, await wrap(member.http, ring.url, held=True), state)
    assert set(keys) == {1, 2}


def _bound(ring: Keyring, recipient: bytes, key: bytes, root: bytes) -> bytes:
    return seal_key(
        recipient,
        key,
        purpose="bound-epoch-key",
        subject_id=str(ring.setup.id),
        epoch=ring.epoch,
        root=root,
    )


async def test_somebody_who_forgot_their_data_password_gets_in(
    new_project: NewProject, sign_in: SignIn, sessionmaker: Sessions
) -> None:
    """A new browser, an emailed code, no keys at hand: an annotator is in (an admin, below)."""
    ring = await server_project(new_project)
    await join_server(ring)
    annotator = await with_own_keys(ring, sign_in, sessionmaker)
    fresh, body = await sign_in(annotator.email)
    assert body["user"]["needsOwnKeys"] is False
    assert await held_identity(fresh, ring.url) is not None


# --- Admins ---------------------------------------------------------------------------------------


async def test_an_admin_keeps_their_own_keys_until_the_second_step_stands_in_for_them(
    new_project: NewProject,
    sign_in: SignIn,
    make_client: ClientFactory,
    queued_code: CodeReader,
    sessionmaker: Sessions,
) -> None:
    ring = await server_project(new_project)
    await join_server(ring)
    admin = await with_own_keys(ring, sign_in, sessionmaker, "admin")
    head = (await ring.state()).head_seq
    refused = await ask_identity(admin.http, ring.url)
    assert (refused.status_code, refused.json()) == (200, None)
    assert (await admin.http.get("/v1/me")).json()["needsOwnKeys"] is True

    # Whoever took their mailbox turns a second step on: it was not shown the account's keys.
    async with make_client(ip="10.8.0.1") as mailbox:
        assert (await emailed(mailbox, admin.email, queued_code)).status_code == 200
        await set_up(mailbox)
        refused = await ask_identity(mailbox, ring.url)
        assert (refused.status_code, refused.json()) == (200, None)
        assert (await ring.state()).head_seq == head

        # The admin's own is, and stands in for the data password from then on.
        await set_user(sessionmaker, admin.id, second_step_proven=True)
        await set_session(sessionmaker, admin.id, None)
        asked = await ask_identity(mailbox, ring.url)
        assert (asked.status_code, problem_type(asked)) == (403, "second-step-required")
        await set_session(sessionmaker, admin.id, datetime.now(UTC))
        held = await held_identity(mailbox, ring.url)
        assert held is not None
        assert (await ring.state()).members[str(admin.id)].ed25519 == held.ed25519
        assert (await mailbox.get("/v1/me")).json()["needsOwnKeys"] is False


async def test_an_admins_identity_is_never_given_to_a_session_without_their_second_step(
    new_project: NewProject,
    sign_in: SignIn,
    make_client: ClientFactory,
    queued_code: CodeReader,
    sessionmaker: Sessions,
) -> None:
    ring = await server_project(new_project)
    await join_server(ring)
    admin = await invite(ring, sign_in, "admin")
    # A new admin never had keys here: they have until their time is over to turn it on.
    assert await held_identity(admin.http, ring.url) is not None
    async with make_client(ip="10.8.0.2") as earlier:
        assert (await emailed(earlier, admin.email, queued_code)).status_code == 200
        secret, _ = await set_up(admin.http)
        # A session an emailed code opened before that is over.
        assert (await ask_identity(earlier, ring.url)).status_code == 401
    # One that has not passed the step is asked for it.
    await set_session(sessionmaker, admin.id, None)
    refused = await ask_identity(admin.http, ring.url)
    assert (refused.status_code, problem_type(refused)) == (403, "second-step-required")
    passed = await admin.http.post("/v1/me/second-step/confirm", json={"code": totp(secret)})
    assert passed.status_code == 204, passed.text
    assert await held_identity(admin.http, ring.url) is not None


# --- End-to-end encrypted projects ----------------------------------------------------------------


async def test_an_end_to_end_encrypted_project_never_gives_or_takes_one(
    new_project: NewProject, sign_in: SignIn, sessionmaker: Sessions, settings: Settings
) -> None:
    ring = Keyring(await new_project())
    await ring.rotate()
    annotator = await ring.join(sign_in, "annotator")
    second = await ring.join(sign_in, "admin")
    for change in (
        {},
        {"open": True, "server_admin_at": datetime.now(UTC), "encryption": "server"},
    ):
        # Whatever the server's own columns say, the log decides.
        async with sessionmaker() as db:
            if change:
                await db.execute(update(Project).values(**change))
            await db.commit()
        for http in (ring.admin, annotator.http, second.http):
            refused = await ask_identity(http, ring.url)
            assert (refused.status_code, refused.json()) == (200, None)
    async with sessionmaker() as db:
        await db.execute(update(Project).values(open=False, server_admin_at=None, encryption="e2e"))
        await db.commit()
    state = await ring.state()
    assert state.members[str(annotator.id)].ed25519 == annotator.identity.ed25519
    # Nor could the server's key put one in the log: replay refuses the record.
    seed = escrow.signer_seed(settings)
    assert seed is not None
    record = Record(
        type="member-key",
        project_id=str(ring.setup.id),
        seq=state.head_seq + 1,
        previous=state.head_hash,
        signer=str(ring.setup.id),
        fields={
            "userId": str(annotator.id),
            "invitationId": None,
            "x25519": bytes(PrivateKey.generate().public_key),
            "ed25519": Identity().ed25519,
        },
    )
    data, signed = sign_record(seed, record)
    async with sessionmaker() as db:
        project = await db.get_one(Project, ring.setup.id)
        with pytest.raises(Exception, match="record"):
            await log.append(
                db,
                project,
                log.SignedRecord(record=data, signature=signed, signer=project.id),
                record,
            )
    # Who starts over there still waits for an admin, and their app asks for the password.
    assert (await annotator.http.get("/v1/me")).json()["needsOwnKeys"] is True
    _, started = await start_over(annotator.http, annotator.id, sessionmaker)
    assert started.status_code == 200, started.text
    [waiting] = (await annotator.http.get("/v1/me/invitations")).json()
    assert (waiting["state"], waiting["open"]) == ("awaiting_key", False)


async def test_in_both_kinds_only_the_end_to_end_one_goes_by_the_persons_keys(
    new_project: NewProject, sign_in: SignIn, sessionmaker: Sessions
) -> None:
    e2e = Keyring(await new_project())
    await e2e.rotate()
    member = await e2e.join(sign_in, "annotator")
    server = await server_project(new_project)
    await join_server(server)
    response, _ = await server.invite(member.email, "annotator")
    assert response.json()["state"] == "active", response.text
    assert (await ask_identity(member.http, e2e.url)).json() is None
    held = await held_identity(member.http, server.url)
    assert held is not None
    assert held.ed25519 != member.identity.ed25519
    assert (await member.http.get("/v1/me")).json()["needsOwnKeys"] is True


# --- The server's secret --------------------------------------------------------------------------


async def test_another_secret_gives_nothing_rather_than_a_wrong_identity(
    new_project: NewProject, sign_in: SignIn, sessionmaker: Sessions
) -> None:
    ring = await server_project(new_project)
    await join_server(ring)
    member = await invite(ring, sign_in)
    assert await held_identity(member.http, ring.url) is not None
    async with sessionmaker() as db:
        # As if the key had been another when it was given.
        await db.execute(
            update(Membership)
            .where(Membership.user_id == member.id)
            .values(held_x25519=b"x" * 32, held_ed25519=b"y" * 32)
        )
        await db.commit()
    refused = await ask_identity(member.http, ring.url)
    assert (refused.status_code, problem_type(refused)) == (409, "escrow-key-missing")


async def test_a_server_with_another_key_says_so_and_never_asks_for_keys_of_ones_own(
    new_project: NewProject, sign_in: SignIn, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A backup restored without its ``open_projects_key``: nobody is moved, given another identity,
    or sent to set a data password up; with the key back everything opens as before."""
    ring = await server_project(new_project)
    await join_server(ring)
    member = await invite(ring, sign_in)
    before = await held_identity(member.http, ring.url)
    with monkeypatch.context() as wrong:
        wrong.setattr(escrow, "private_key", lambda _settings: b"\x07" * 32)
        refused = await ask_identity(member.http, ring.url)
        assert (refused.status_code, problem_type(refused)) == (409, "escrow-key-missing")
    after = await held_identity(member.http, ring.url)
    assert before is not None
    assert after is not None
    assert bytes(after.signing) == bytes(before.signing)


async def test_the_servers_key_is_checked_at_start_up_and_an_offline_copy_by_command(
    new_project: NewProject,
    sessionmaker: Sessions,
    settings: Settings,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """The one secret behind every server-encrypted project (threat model): found wrong before
    anybody signs in, and a copy proven good without a restore. An end-to-end encrypted project is
    no part of it, and no key is ever printed."""
    ring = await server_project(new_project)
    await new_project()
    async with sessionmaker() as db:
        slug = await db.scalar(select(Project.slug).where(Project.id == ring.setup.id))
    caplog.set_level(logging.WARNING)
    caplog.clear()
    await escrow.report_closed(sessionmaker, settings)
    assert not caplog.records
    wrong = "07" * 32
    other = settings.model_copy(update={"open_projects_key": SecretStr(wrong)})
    await escrow.report_closed(sessionmaker, other)
    assert [getattr(record, "projects", None) for record in caplog.records] == [[slug]]

    assert settings.open_projects_key is not None
    right = settings.open_projects_key.get_secret_value()
    for name, content in {"good": f"{right}\n", "bad": wrong, "torn": right[:40]}.items():
        (tmp_path / name).write_text(content)

    def check(*args: str) -> str:
        parsed = admin.parser().parse_args(["check-projects-key", *args])
        parsed.run(settings, parsed)
        return capsys.readouterr().out

    assert "opens every" in await asyncio.to_thread(check)
    assert "This copy opens every" in await asyncio.to_thread(check, str(tmp_path / "good"))
    for name, said in {"bad": str(slug), "torn": "not a key"}.items():
        with pytest.raises(SystemExit) as refused:
            await asyncio.to_thread(check, str(tmp_path / name))
        assert said in str(refused.value.code)
        assert wrong not in str(refused.value.code)


async def test_past_the_deadline_an_unproven_admin_has_the_identity_but_no_admins_power(
    new_project: NewProject,
    sign_in: SignIn,
    make_client: ClientFactory,
    queued_code: CodeReader,
    sessionmaker: Sessions,
) -> None:
    """Somebody with keys of their own who joined as an annotator, and was made an admin later: the
    server holds their identity already, so nothing asked for the second step's proof. A thief of
    their mailbox gets what a thief of an annotator's gets, and nothing that only admins do."""
    ring = await server_project(new_project)
    await join_server(ring)
    member = await invite(ring, sign_in)
    kept = await member.http.put("/v1/me/keys", json=identity_keys(Identity()))
    assert kept.status_code == 200, kept.text
    assert await held_identity(member.http, ring.url) is not None
    async with sessionmaker() as db:
        await db.execute(
            update(Membership).where(Membership.user_id == member.id).values(role="admin")
        )
        await db.commit()
    await set_user(
        sessionmaker, member.id, second_step_due=datetime.now(UTC) - timedelta(minutes=1)
    )
    async with make_client(ip="10.8.0.9") as thief:
        assert (await emailed(thief, member.email, queued_code)).status_code == 200
        await set_up(thief)
        assert await held_identity(thief, ring.url) is not None
        assert (await thief.get(ring.url)).json()["membership"]["heldBack"] is True
        for path in ("members", "audit", "exports"):
            refused = await thief.get(f"{ring.url}/{path}")
            assert refused.status_code == 403, path
        invitation = ring.sign(
            "invitation",
            invitationId=str(uuid.uuid7()),
            email="accomplice@example.org",
            role="admin",
        )
        assert (
            await thief.post(f"{ring.url}/invitations", json={"record": invitation})
        ).status_code == 403


async def admits(
    sessionmaker: Sessions, ring: Keyring, member: Member, key: Identity, root: bytes
) -> bool:
    """Whether the API takes a new annotation of the member's signed with ``key``."""
    signed, by_key = signature(ring, root, member, key, ring.epoch)
    async with sessionmaker() as db:
        project = await db.get_one(Project, ring.setup.id)
        try:
            await check_member_signature(
                db,
                project,
                writer=member.id,
                author=member.id,
                annotation_id=uuid.UUID(ANNOTATION),
                revision=1,
                target=Target(kind=TargetKind.SERIES, id=uuid.UUID(SERIES)),
                task_ref="finding@1",
                consensus=None,
                derived_from=[],
                payload=Payload.model_construct(
                    enc=signed.payload,
                    epoch=ring.epoch,
                    signed_by=MemberSignature.model_construct(user=member.id, signature=by_key),
                ),
            )
        except ProblemError as error:
            assert error.status == 422
            return False
    return True


@pytest.mark.parametrize("by", ["console", "command"])
async def test_after_a_reset_the_identity_somebody_took_signs_nothing_new(
    new_project: NewProject,
    sign_in: SignIn,
    make_client: ClientFactory,
    queued_code: CodeReader,
    sessionmaker: Sessions,
    settings: Settings,
    by: str,
) -> None:
    """Whoever turned the second step on with an admin's mailbox took the identity the server holds
    for them. An operator resets the step: what they took is nobody's any more."""
    ring = await server_project(new_project)
    await join_server(ring)
    owner = await invite(ring, sign_in, "admin")
    async with make_client(ip="10.8.1.1") as thief:
        assert (await emailed(thief, owner.email, queued_code)).status_code == 200
        laptop = SoftAuthenticator(WEB_ORIGIN)
        assert (await register_passkey(thief, laptop)).status_code == 201
        assert (await thief.post("/v1/me/second-step/passkey", json={})).status_code == 200
        taken = await held_identity(thief, ring.url)
        assert taken is not None
        before = await ring.state()
        signed, earlier = signature(ring, before.root, owner, taken, ring.epoch)
        assert await admits(sessionmaker, ring, owner, taken, before.root)

        if by == "console":
            operator, _ = await sign_in(is_superadmin=True)
            secret, _ = await set_up(operator)
            reset = await operator.post(
                f"/v1/admin/users/{owner.id}/second-step/reset", json={"code": totp(secret)}
            )
            assert reset.status_code == 200, reset.text
        else:
            await admin.reset_account_second_step(settings, owner.email)
        # At once, not when the person is back. What they had open ends, and the passkey they made.
        state = await ring.state()
        assert (state.head_seq, state.epoch) == (before.head_seq + 1, before.epoch)
        assert state.members[str(owner.id)].ed25519 != taken.ed25519
        assert (await thief.get("/v1/me")).status_code == 401
        assert (await passkey_sign_in(thief, laptop)).status_code == 400
    assert not await admits(sessionmaker, ring, owner, taken, state.root)
    # What was signed before stays theirs.
    verify_annotation(state, signed, earlier)

    async with make_client(ip="10.8.1.2") as back:
        assert (await emailed(back, owner.email, queued_code)).status_code == 200
        await set_up(back)
        new = await held_identity(back, ring.url)
        assert new is not None and new.ed25519 == state.members[str(owner.id)].ed25519
        assert await admits(sessionmaker, ring, owner, new, state.root)
        # The project's key is the same.
        keys = open_wrap(ring.setup.id, new, await wrap(back, ring.url, held=True), state)
        assert keys[ring.epoch].private_key == bytes(ring.epochs[ring.epoch])
        assert (await ring.state()).head_seq == state.head_seq


async def test_an_identity_a_reset_could_not_replace_signs_nothing_until_it_is(
    new_project: NewProject, sign_in: SignIn, sessionmaker: Sessions, settings: Settings
) -> None:
    """The command ran without the projects' key, say: the member's next request replaces it."""
    ring = await server_project(new_project)
    await join_server(ring)
    member = await invite(ring, sign_in, "admin")
    taken = await held_identity(member.http, ring.url)
    assert taken is not None
    await set_up(member.http)
    without = settings.model_copy(update={"open_projects_key": None})
    await admin.reset_account_second_step(without, member.email)
    state = await ring.state()
    assert state.members[str(member.id)].ed25519 == taken.ed25519
    assert not await admits(sessionmaker, ring, member, taken, state.root)
