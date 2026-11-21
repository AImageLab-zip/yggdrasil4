import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from conftest import ClientFactory, SignIn
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_projects import problem_type

from ygg_api import __version__, admin
from ygg_api.audit import AuditEvent
from ygg_api.errors import ProblemError
from ygg_api.instance import maintenance
from ygg_api.instance.models import MaintenanceState, MaintenanceWindow
from ygg_api.settings import Settings


def iso(moment: datetime) -> str:
    return moment.isoformat()


def ahead(minutes: float) -> str:
    return iso(datetime.now(UTC) + timedelta(minutes=minutes))


async def status(http: httpx2.AsyncClient) -> dict[str, Any]:
    response = await http.get("/v1/instance/maintenance")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def schedule(superadmin: httpx2.AsyncClient, **fields: Any) -> dict[str, Any]:
    body = {"startsAt": ahead(30), "durationMinutes": 10, "reason": "Update to 1a2b3c4", **fields}
    response = await superadmin.post("/v1/admin/maintenance", json=body)
    assert response.status_code == 201, response.text
    window: dict[str, Any] = response.json()
    return window


async def instance_events(
    sessionmaker: async_sessionmaker[AsyncSession],
) -> list[tuple[str, uuid.UUID | None, uuid.UUID | None]]:
    async with sessionmaker() as db:
        events = await db.scalars(
            select(AuditEvent).where(AuditEvent.project_id.is_(None)).order_by(AuditEvent.seq)
        )
        return [(e.action, e.actor_id, e.object_id) for e in events]


def args(*argv: str) -> Any:
    return admin.parser().parse_args(["maintenance", *argv])


# --- Public status ----------------------------------------------------------------------------


async def test_status_announces_the_open_window_without_its_reason(
    superadmin: httpx2.AsyncClient, client: httpx2.AsyncClient, settings: Settings
) -> None:
    assert await status(client) == {"window": None, "version": __version__}

    window = await schedule(superadmin, reason="Update to 1a2b3c4: secret operator note")
    public = await status(client)
    assert public == {
        "window": {
            "id": window["id"],
            "startsAt": window["startsAt"],
            "durationMinutes": 10,
            "state": "scheduled",
            "note": "",
        },
        "version": __version__,
    }
    assert "secret" not in json.dumps(public)

    await admin.maintenance_command(settings, args("begin", window["id"]))
    assert (await status(client))["window"]["state"] == "in-progress"

    await admin.maintenance_command(settings, args("finish", window["id"]))
    assert (await status(client))["window"] is None


async def test_status_needs_no_session_or_origin(make_client: ClientFactory) -> None:
    async with make_client(origin=None) as anonymous:
        response = await anonymous.get("/v1/instance/maintenance")
    assert response.status_code == 200, response.text


# --- Console ----------------------------------------------------------------------------------


async def test_one_window_is_open_at_a_time(superadmin: httpx2.AsyncClient) -> None:
    first = await schedule(superadmin)
    refused = await superadmin.post(
        "/v1/admin/maintenance", json={"startsAt": ahead(60), "durationMinutes": 5}
    )
    assert (refused.status_code, problem_type(refused)) == (409, "maintenance-open")

    cancelled = await superadmin.post(f"/v1/admin/maintenance/{first['id']}/cancel")
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["state"] == "cancelled"
    assert cancelled.json()["endedAt"] is not None
    second = await schedule(superadmin, durationMinutes=240)

    listing = await superadmin.get("/v1/admin/maintenance")
    assert listing.status_code == 200, listing.text
    body = listing.json()
    assert body["open"]["id"] == second["id"]
    assert [w["id"] for w in body["windows"]] == [second["id"], first["id"]]
    assert body["windows"][0]["reason"] == "Update to 1a2b3c4"
    assert body["windows"][0]["createdByEmail"].endswith("@example.org")


async def test_rescheduling_to_the_past_starts_now(superadmin: httpx2.AsyncClient) -> None:
    window = await schedule(superadmin)
    before = datetime.now(UTC)
    moved = await superadmin.patch(
        f"/v1/admin/maintenance/{window['id']}",
        json={"startsAt": iso(before - timedelta(days=1)), "durationMinutes": 20},
    )
    assert moved.status_code == 200, moved.text
    starts_at = datetime.fromisoformat(moved.json()["startsAt"])
    assert before <= starts_at <= datetime.now(UTC)
    assert (moved.json()["durationMinutes"], moved.json()["state"]) == (20, "scheduled")

    # Only the duration: the start stays.
    longer = await superadmin.patch(
        f"/v1/admin/maintenance/{window['id']}", json={"durationMinutes": 30}
    )
    assert longer.json()["startsAt"] == moved.json()["startsAt"]


async def test_console_refuses_a_past_start(superadmin: httpx2.AsyncClient) -> None:
    refused = await superadmin.post(
        "/v1/admin/maintenance", json={"startsAt": ahead(-60), "durationMinutes": 10}
    )
    assert (refused.status_code, problem_type(refused)) == (422, "start-in-past")
    assert (await status(superadmin))["window"] is None
    # A few seconds of clock skew is not a past start.
    window = await schedule(superadmin, startsAt=ahead(-0.2))
    assert window["state"] == "scheduled"


async def test_bodies_are_checked(superadmin: httpx2.AsyncClient) -> None:
    for body in (
        {"startsAt": ahead(5), "durationMinutes": 0},
        {"startsAt": ahead(5), "durationMinutes": 241},
        {"startsAt": "2026-11-07T10:00:00", "durationMinutes": 5},  # no offset
        {"startsAt": ahead(5), "durationMinutes": 5, "reason": "x" * 501},
    ):
        refused = await superadmin.post("/v1/admin/maintenance", json=body)
        assert refused.status_code == 422, body


async def test_only_scheduled_windows_move_or_cancel(
    superadmin: httpx2.AsyncClient, settings: Settings
) -> None:
    window = await schedule(superadmin)
    path = f"/v1/admin/maintenance/{window['id']}"
    await admin.maintenance_command(settings, args("begin", window["id"]))

    for method, url, body in (
        ("PATCH", path, {"durationMinutes": 5}),
        ("POST", f"{path}/cancel", None),
    ):
        refused = await superadmin.request(method, url, json=body)
        assert (refused.status_code, problem_type(refused)) == (409, "status-transition"), url
    # Not even the command line replaces a window in progress.
    with pytest.raises(ProblemError) as open_one:
        await admin.maintenance_command(settings, args("schedule", "--replace"))
    assert open_one.value.slug == "maintenance-open"

    await admin.maintenance_command(settings, args("finish", window["id"], "--failed"))
    with pytest.raises(ProblemError) as again:
        await admin.maintenance_command(settings, args("finish", window["id"]))
    assert again.value.slug == "status-transition"
    with pytest.raises(ProblemError) as begun:
        await admin.maintenance_command(settings, args("begin", window["id"]))
    assert begun.value.slug == "status-transition"

    missing = await superadmin.post(f"/v1/admin/maintenance/{uuid.uuid7()}/cancel")
    assert (missing.status_code, problem_type(missing)) == (404, "not-found")


async def test_console_actions_are_audited(
    superadmin: httpx2.AsyncClient, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    window = await schedule(superadmin)
    window_id = uuid.UUID(window["id"])
    await superadmin.patch(f"/v1/admin/maintenance/{window_id}", json={"durationMinutes": 15})
    await superadmin.post(f"/v1/admin/maintenance/{window_id}/cancel")

    actor = uuid.UUID(window["createdBy"])
    assert await instance_events(sessionmaker) == [
        ("maintenance.schedule", actor, window_id),
        ("maintenance.reschedule", actor, window_id),
        ("maintenance.cancel", actor, window_id),
    ]


async def test_the_public_note_reaches_users(
    superadmin: httpx2.AsyncClient, client: httpx2.AsyncClient
) -> None:
    window = await schedule(superadmin, note="  Uploads   pause  ")
    assert window["note"] == "Uploads pause"
    assert (await status(client))["window"]["note"] == "Uploads pause"
    changed = await superadmin.patch(f"/v1/admin/maintenance/{window['id']}", json={"note": ""})
    assert changed.status_code == 200, changed.text
    assert (await status(client))["window"]["note"] == ""


async def test_end_now_closes_a_started_window(
    superadmin: httpx2.AsyncClient,
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    window = await schedule(superadmin)
    early = await superadmin.post(f"/v1/admin/maintenance/{window['id']}/end")
    assert early.status_code == 409, early.text

    started = await superadmin.patch(
        f"/v1/admin/maintenance/{window['id']}", json={"startsAt": ahead(-5)}
    )
    assert started.status_code == 200, started.text
    ended = await superadmin.post(f"/v1/admin/maintenance/{window['id']}/end")
    assert ended.status_code == 200, ended.text
    assert ended.json()["state"] == "done"
    assert ended.json()["endedAt"] is not None
    assert (await status(client))["window"] is None
    actions = [action for action, _, _ in await instance_events(sessionmaker)]
    assert actions[-1] == "maintenance.end"


async def test_a_window_no_deploy_began_is_missed(
    superadmin: httpx2.AsyncClient,
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    window = await schedule(superadmin)
    window_id = uuid.UUID(window["id"])
    async with sessionmaker() as db:
        await db.execute(
            update(MaintenanceWindow)
            .where(MaintenanceWindow.id == window_id)
            .values(starts_at=datetime.now(UTC) - timedelta(minutes=45))
        )
        await db.commit()
    # Overdue: users no longer see it, before the periodic job even runs.
    assert (await status(client))["window"] is None
    async with sessionmaker() as db:
        assert await maintenance.expire_missed(db) == 1
        await db.commit()
    listed = (await superadmin.get("/v1/admin/maintenance")).json()
    assert listed["open"] is None
    assert listed["windows"][0]["state"] == "missed"
    events = await instance_events(sessionmaker)
    assert events[-1] == ("maintenance.missed", None, window_id)
    # Another window may be scheduled at once, and a late deploy may still begin the missed one
    # only while none is open.
    await schedule(superadmin)
    async with sessionmaker() as db:
        with pytest.raises(ProblemError):
            await maintenance.begin(db, window_id)


async def test_a_dismissal_follows_the_account(
    sign_in: SignIn, superadmin: httpx2.AsyncClient, make_client: ClientFactory
) -> None:
    window = await schedule(superadmin)
    email = f"user-{uuid.uuid4().hex[:8]}@example.org"
    first, _ = await sign_in(email)
    assert (await first.get("/v1/me")).json()["maintenanceDismissed"] is None
    dismissed = await first.put("/v1/me/maintenance-dismissal", json={"windowId": window["id"]})
    assert dismissed.status_code == 204, dismissed.text
    second, _ = await sign_in(email)
    assert (await second.get("/v1/me")).json()["maintenanceDismissed"] == window["id"]


# --- Command line -----------------------------------------------------------------------------


async def test_command_line_schedules_begins_and_finishes(
    settings: Settings, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    before = datetime.now(UTC)
    first = await admin.maintenance_command(
        settings, args("schedule", "--reason", "Update to 1a2b3c4")
    )
    assert first.state is MaintenanceState.SCHEDULED
    assert (first.duration_minutes, first.reason) == (10, "Update to 1a2b3c4")
    assert before + timedelta(minutes=29) < first.starts_at < before + timedelta(minutes=31)

    with pytest.raises(ProblemError) as refused:
        await admin.maintenance_command(settings, args("schedule"))
    assert refused.value.slug == "maintenance-open"

    # A newer commit replaces the scheduled window.
    second = await admin.maintenance_command(
        settings, args("schedule", "--at", "2099-01-01T10:00:00Z", "--duration", "15", "--replace")
    )
    assert second.starts_at == datetime(2099, 1, 1, 10, tzinfo=UTC)
    shown = await admin.maintenance_command(settings, args("show", str(first.id)))
    assert shown.state is MaintenanceState.CANCELLED

    begun = await admin.maintenance_command(settings, args("begin", str(second.id)))
    assert (begun.state, begun.began_at is not None) == (MaintenanceState.IN_PROGRESS, True)
    done = await admin.maintenance_command(settings, args("finish", str(second.id)))
    assert (done.state, done.ended_at is not None) == (MaintenanceState.DONE, True)

    # Schedule and cancel are audited with no actor; begin and finish only stamp the row.
    assert await instance_events(sessionmaker) == [
        ("maintenance.schedule", None, first.id),
        ("maintenance.cancel", None, first.id),
        ("maintenance.schedule", None, second.id),
    ]
    async with sessionmaker() as db:
        stored = await db.get_one(MaintenanceWindow, second.id)
    assert stored.created_by is None


async def test_command_line_takes_the_public_note(settings: Settings) -> None:
    window = await admin.maintenance_command(
        settings, args("schedule", "--note", "  Back   by noon. ", "--replace")
    )
    assert window.note == "Back by noon."
    with pytest.raises(ProblemError) as refused:
        await admin.maintenance_command(
            settings, args("schedule", "--note", "x" * 281, "--replace")
        )
    assert refused.value.slug == "invalid-note"
    await admin.maintenance_command(settings, args("cancel", str(window.id)))


def test_command_line_prints_one_json_object(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(admin, "get_settings", lambda: settings)
    monkeypatch.setattr(admin, "configure_logging", lambda level: None)
    admin.main(["maintenance", "schedule", "--in", "5", "--duration", "3"])
    printed = json.loads(capsys.readouterr().out)
    assert set(printed) == {
        "id",
        "startsAt",
        "durationMinutes",
        "state",
        "reason",
        "note",
        "beganAt",
        "endedAt",
    }
    assert (printed["state"], printed["durationMinutes"]) == ("scheduled", 3)

    admin.main(["maintenance", "cancel", printed["id"]])
    assert json.loads(capsys.readouterr().out)["state"] == "cancelled"

    with pytest.raises(SystemExit) as failed:
        admin.main(["maintenance", "begin", printed["id"]])
    assert "status-transition" in str(failed.value.code)

    with pytest.raises(SystemExit):  # --in and --at together
        admin.main(["maintenance", "schedule", "--in", "5", "--at", "2099-01-01T00:00:00Z"])
    with pytest.raises(SystemExit):  # an offset is required
        admin.main(["maintenance", "schedule", "--at", "2099-01-01T00:00:00"])
