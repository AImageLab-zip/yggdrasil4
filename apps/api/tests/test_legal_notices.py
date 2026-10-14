"""The notices the terms of use promise, sent by the platform (WP-107): a project's end to its
admins, and a change to the terms to every project's admins."""

from datetime import UTC, datetime, timedelta

import httpx2
from conftest import NewProject
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_projects import problem_type
from test_requests_users import instance_actions, mail_to, run_mail_jobs

from ygg_api.instance import legal


def day(days: int) -> str:
    return (datetime.now(UTC).date() + timedelta(days=days)).isoformat()


async def test_an_end_notice_reaches_the_projects_admins(
    superadmin: httpx2.AsyncClient,
    new_project: NewProject,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    project = await new_project()
    admin = (await project.admin.get("/v1/me")).json()["email"]
    await mail_to(admin)
    url = f"/v1/admin/projects/{project.id}/end-notice"
    past = await superadmin.post(url, json={"endsOn": day(-1)})
    assert (past.status_code, problem_type(past)) == (422, "invalid-date")
    sent = await superadmin.post(url, json={"endsOn": day(60)})
    assert sent.status_code == 200, sent.text
    assert sent.json() == {"recipients": 1}
    await run_mail_jobs(sessionmaker, legal.SEND_TASK)
    [notice] = await mail_to(admin)
    assert notice["Subject"].startswith("Your project ends on ")
    assert "Export what you need" in notice["Text"]
    assert ("project.end-notice", str(project.id)) in await instance_actions(superadmin)


async def test_a_terms_notice_needs_thirty_days(
    superadmin: httpx2.AsyncClient,
    new_project: NewProject,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    project = await new_project()
    admin = (await project.admin.get("/v1/me")).json()["email"]
    await mail_to(admin)
    body = {"effectiveOn": day(10), "summary": "Exports are kept 14 days at most."}
    early = await superadmin.post("/v1/admin/terms-notice", json=body)
    assert (early.status_code, problem_type(early)) == (422, "invalid-date")
    lawful = await superadmin.post("/v1/admin/terms-notice", json={**body, "requiredByLaw": True})
    assert lawful.status_code == 200, lawful.text
    assert lawful.json()["recipients"] >= 1
    await run_mail_jobs(sessionmaker, legal.SEND_TASK)
    [notice] = await mail_to(admin)
    assert notice["Subject"].startswith("The terms of use change on ")
    assert "Exports are kept 14 days at most." in notice["Text"]
    assert ("instance.terms-notice", None) in await instance_actions(superadmin)
