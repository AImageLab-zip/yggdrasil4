"""The setup draft kept on the server for a project's admins."""

import os

from conftest import NewProject, SignIn
from signing import b64
from test_members import Keyring
from test_projects import problem_type


def sealed(base: int, epoch: int = 1) -> dict[str, object]:
    return {"base": base, "epoch": epoch, "enc": b64(os.urandom(120))}


async def test_admins_keep_one_draft_with_revisions(
    new_project: NewProject, sign_in: SignIn
) -> None:
    ring = Keyring(await new_project())
    url = f"{ring.url}/setup-draft"
    # Before the project key exists there is nothing to seal under.
    assert (await ring.admin.put(url, json=sealed(0))).status_code == 409
    await ring.rotate()
    assert (await ring.admin.get(url)).json() is None

    first = await ring.admin.put(url, json=sealed(0))
    assert first.status_code == 200, first.text
    assert first.json()["revision"] == 1
    second_admin = await ring.join(sign_in, role="admin")
    stored = (await second_admin.http.get(url)).json()
    assert stored["enc"] == first.json()["enc"]
    assert stored["updatedBy"] == first.json()["updatedBy"]

    # The second admin continues it; the first admin's next write, from revision 1, is refused.
    continued = await second_admin.http.put(url, json=sealed(1))
    assert continued.json()["revision"] == 2
    stale = await ring.admin.put(url, json=sealed(1))
    assert stale.status_code == 409
    assert problem_type(stale) == "draft-changed"
    assert problem_type(await ring.admin.put(url, json=sealed(2, epoch=2))) == "stale-epoch"

    # Members other than admins never see it.
    annotator = await ring.join(sign_in, role="annotator")
    assert (await annotator.http.get(url)).status_code == 403
    assert (await annotator.http.put(url, json=sealed(2))).status_code == 403

    assert (await ring.admin.delete(url)).status_code == 204
    assert (await ring.admin.get(url)).json() is None
    assert (await ring.admin.put(url, json=sealed(0))).json()["revision"] == 1
