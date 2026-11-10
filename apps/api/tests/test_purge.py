"""What outlives a crypto-shred (unconfirmed items 6 and 7 of the review): leftover
objects of deleted projects, and their queued emails, against the compose services."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from conftest import CodeReader, NewProject
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import (
    _bucket_configured,  # noqa: F401 (a session fixture)
    data,  # noqa: F401 (a fixture)
)
from test_members import Keyring, new_email
from test_requests_users import submit

from ygg_api import mail
from ygg_api.annotations.models import (
    Annotation,
    AnnotationDeletion,
    AnnotationRevision,
    AnnotationSession,
)
from ygg_api.audit import AuditEvent
from ygg_api.instance import purge
from ygg_api.instance import requests as project_requests
from ygg_api.instance.models import ProjectRequest
from ygg_api.projects import notify
from ygg_api.projects.models import Project
from ygg_api.storage import Storage


async def put_object(storage: Storage, key: str) -> None:
    await asyncio.to_thread(storage.client.put_object, Bucket=storage.bucket, Key=key, Body=b"x")


def keys_under(storage: Storage, prefix: str) -> list[str]:
    listing = storage.client.list_objects_v2(Bucket=storage.bucket, Prefix=prefix)
    return [item["Key"] for item in listing.get("Contents", [])]


async def shred(superadmin: httpx2.AsyncClient, project_id: uuid.UUID, slug: str) -> None:
    deleted = await superadmin.delete(f"/v1/admin/projects/{project_id}", params={"confirm": slug})
    assert deleted.status_code == 204, deleted.text


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """Messages the email tasks hand to SMTP, kept here instead."""
    outbox: list[Any] = []

    async def send(settings: Any, message: Any) -> None:
        del settings
        outbox.append(message)

    monkeypatch.setattr(mail, "send", send)
    return outbox


async def test_a_project_whose_annotations_name_its_sessions_is_deleted(
    lab: Lab,  # noqa: F811
    superadmin: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    """Revisions and deletion records name the annotation session they were written in: the
    project's deletion cascades to both, in an order of Postgres's choosing, and the references
    are checked once all of it has run (migration 0062; before it, a 500)."""
    tree = await lab.tree()
    written = await lab.annotate(lab.annotator.http, "mask", "series", tree.series[0], assets=[])
    project_id = lab.data.ring.setup.id
    session_id = uuid.uuid7()
    now = datetime.now(UTC)
    async with sessionmaker() as db:
        # Postgres cascades in the order the foreign keys were made. A migrated database made the
        # annotations' long before the sessions', so their rows go first and nothing is left to
        # refuse; one restored from a dump (live was) makes them by name, sessions first. Made
        # again here, the annotations' cascade runs last, as there.
        await db.execute(
            text(
                "ALTER TABLE annotations DROP CONSTRAINT fk_annotations_project_id_projects;"
                " ALTER TABLE annotations ADD CONSTRAINT fk_annotations_project_id_projects"
                " FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE CASCADE"
            )
        )
        db.add(
            AnnotationSession(
                id=session_id,
                project_id=project_id,
                user_id=lab.annotator.id,
                started_at=now,
                last_seen_at=now,
            )
        )
        await db.flush()
        annotation_id = uuid.UUID(written["id"])
        # Revisions are immutable: the session's is the next one, as the revision route adds it.
        first = await db.get_one(AnnotationRevision, (annotation_id, 1))
        db.add(
            AnnotationRevision(
                annotation_id=annotation_id,
                revision=2,
                project_id=first.project_id,
                task_version=first.task_version,
                status=first.status,
                method=first.method,
                derived_from=[],
                assets=[],
                payload=first.payload,
                epoch=first.epoch,
                key_mode=first.key_mode,
                session_id=session_id,
                reverts_session_id=session_id,
            )
        )
        await db.execute(
            update(Annotation).where(Annotation.id == annotation_id).values(revision=2)
        )
        db.add(
            AnnotationDeletion(
                annotation_id=annotation_id,
                revision=2,
                user_id=lab.annotator.id,
                session_id=session_id,
                deleted_at=now,
            )
        )
        await db.commit()

    await shred(superadmin, project_id, lab.data.ring.setup.body["slug"])
    async with sessionmaker() as db:
        assert await db.get(Project, project_id) is None
        assert await db.get(AnnotationSession, session_id) is None


async def test_the_reconciler_removes_a_deleted_projects_leftovers(
    new_project: NewProject,
    superadmin: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    storage: Storage,
) -> None:
    gone, live = await new_project(), await new_project()
    stranger = uuid.uuid7()  # A prefix this database never knew: another installation's.
    prefixes = {setup.id: purge.project_prefix(setup.id) for setup in (gone, live)}
    try:
        for prefix in (*prefixes.values(), purge.project_prefix(stranger)):
            await put_object(storage, f"{prefix}a/{uuid.uuid7()}")
        await storage.create_multipart_upload(f"{prefixes[gone.id]}a/{uuid.uuid7()}")
        await shred(superadmin, gone.id, gone.body["slug"])
        # The purge job gave up (or never ran).
        async with sessionmaker() as db:
            await db.execute(
                text("DELETE FROM procrastinate_jobs WHERE task_name = 'instance.purge_project'")
            )
            await db.commit()

        later = datetime.now(UTC) + timedelta(days=1)
        async with sessionmaker() as db:
            # Not before upload URLs issued before the deletion have expired.
            early = await purge.reconcile_prefixes(db, storage, prefix=f"p/{gone.id}")
            assert early == 0 and keys_under(storage, prefixes[gone.id])
            for target in (gone.id, live.id, stranger):
                await purge.reconcile_prefixes(db, storage, later, prefix=f"p/{target}")
        assert keys_under(storage, prefixes[gone.id]) == []
        assert await storage.list_multipart_uploads(prefixes[gone.id]) == []
        assert len(keys_under(storage, prefixes[live.id])) == 1
        assert len(keys_under(storage, purge.project_prefix(stranger))) == 1

        async with sessionmaker() as db:
            events = list(
                await db.scalars(
                    select(AuditEvent)
                    .where(AuditEvent.project_id.is_(None), AuditEvent.action == "project.purge")
                    .order_by(AuditEvent.seq)
                )
            )
        assert [(event.object_id, event.actor_id) for event in events] == [(gone.id, None)]
        # Nothing left: the next run neither purges nor audits again.
        async with sessionmaker() as db:
            assert await purge.reconcile_prefixes(db, storage, later, prefix=f"p/{gone.id}") == 0
    finally:
        for prefix in (*prefixes.values(), purge.project_prefix(stranger)):
            for upload in await storage.list_multipart_uploads(prefix):
                await storage.abort_multipart_upload(upload["Key"], upload["UploadId"])
            await storage.delete_prefix(prefix)


async def test_a_shredded_projects_invitation_is_not_sent(
    new_project: NewProject,
    superadmin: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    sent: list[Any],
) -> None:
    ring = Keyring(await new_project())
    email = new_email()
    invited, _ = await ring.invite(email, "annotator")
    assert invited.status_code == 201, invited.text
    query = text(
        "SELECT args FROM procrastinate_jobs"
        " WHERE task_name = 'projects.send_invitation_email' AND args->>'to' = :to"
    )
    async with sessionmaker() as db:
        [queued] = list(await db.scalars(query, {"to": email}))

    await shred(superadmin, ring.setup.id, ring.setup.body["slug"])

    # The job is gone with the project, and a worker that had already taken it sends nothing.
    async with sessionmaker() as db:
        assert list(await db.scalars(query, {"to": email})) == []
    await notify.send_invitation_email(**queued)
    assert sent == []


async def test_an_invitation_revoked_before_sending_is_not_sent(
    new_project: NewProject,
    sessionmaker: async_sessionmaker[AsyncSession],
    sent: list[Any],
) -> None:
    ring = Keyring(await new_project())
    await ring.rotate()
    email = new_email()
    invited, invitation_id = await ring.invite(email, "annotator")
    assert invited.status_code == 201, invited.text
    async with sessionmaker() as db:
        [queued] = list(
            await db.scalars(
                text(
                    "SELECT args FROM procrastinate_jobs"
                    " WHERE task_name = 'projects.send_invitation_email' AND args->>'to' = :to"
                ),
                {"to": email},
            )
        )
    await notify.send_invitation_email(**queued)
    assert len(sent) == 1

    record = ring.sign("removal", subjectId=str(invitation_id))
    revoked = await ring.admin.post(f"{ring.url}/removals", json={"record": record})
    assert revoked.status_code == 200, revoked.text
    await notify.send_invitation_email(**queued)
    assert len(sent) == 1


async def test_a_request_email_needs_the_request(
    client: httpx2.AsyncClient,
    queued_code: CodeReader,
    superadmin: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    sent: list[Any],
) -> None:
    request = await submit(client, queued_code)
    asked = await superadmin.post(
        f"/v1/admin/project-requests/{request['id']}/ask", json={"message": "Which scanners?"}
    )
    assert asked.status_code == 200, asked.text
    async with sessionmaker() as db:
        [queued] = list(
            await db.scalars(
                text(
                    "SELECT args FROM procrastinate_jobs"
                    " WHERE task_name = 'instance.send_request_email' AND args->>'to' = :to"
                ),
                {"to": request["email"]},
            )
        )
        # Retention deleted the request before the worker got to it.
        await db.execute(
            delete(ProjectRequest).where(ProjectRequest.id == uuid.UUID(request["id"]))
        )
        await db.commit()
    await project_requests.send_request_email(**queued)
    assert sent == []
