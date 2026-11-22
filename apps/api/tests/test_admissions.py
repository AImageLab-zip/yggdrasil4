"""`GET /v1/me/admissions`: who waits for the project key where the caller manages members."""

from conftest import SignIn
from signing import Identity
from test_annotations import Lab, lab  # noqa: F401 (a fixture)
from test_data import _bucket_configured, data  # noqa: F401 (fixtures)
from test_members import new_email, set_keys


async def test_admissions_list_who_waits_for_admins_only(lab: Lab, sign_in: SignIn) -> None:  # noqa: F811
    project_id = str(lab.data.ring.setup.id)

    # Nobody waits: the project is left out.
    response = await lab.admin.get("/v1/me/admissions")
    assert response.status_code == 200, response.text
    assert all(row["projectId"] != project_id for row in response.json())

    # One invitee with keys waits; one without keys cannot be let in yet.
    ready, unready = new_email(), new_email()
    http, _ = await sign_in(ready)
    await set_keys(http, Identity())
    await sign_in(unready)
    for email in (ready, unready):
        invited, _ = await lab.data.ring.invite(email, "viewer")
        assert invited.status_code == 201, invited.text

    response = await lab.admin.get("/v1/me/admissions")
    assert response.status_code == 200, response.text
    [row] = [row for row in response.json() if row["projectId"] == project_id]
    [member] = row["members"]
    assert member["email"] == ready and member["state"] == "awaiting_key"
    assert member["keys"] is not None

    # An annotator manages no members; the invitee is no member yet.
    for caller in (lab.annotator.http, http):
        response = await caller.get("/v1/me/admissions")
        assert response.status_code == 200, response.text
        assert all(row["projectId"] != project_id for row in response.json())
