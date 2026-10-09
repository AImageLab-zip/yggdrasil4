"""The guides an account has seen (WP-77): one state per account, shared by its devices."""

from conftest import SignIn
from test_projects import problem_type


async def test_a_new_account_has_seen_nothing(sign_in: SignIn) -> None:
    http, _ = await sign_in()

    response = await http.get("/v1/me/guides")

    assert response.status_code == 200, response.text
    assert response.json() == {"tours": [], "news": None}


async def test_keys_accumulate_across_devices_and_news_is_replaced(sign_in: SignIn) -> None:
    email = "guides@example.org"
    laptop, _ = await sign_in(email)
    tablet, _ = await sign_in(email)

    first = await laptop.patch("/v1/me/guides", json={"tours": ["projects"], "news": "guides"})
    assert first.status_code == 200, first.text
    second = await tablet.patch(
        "/v1/me/guides", json={"tours": ["project.admin", "projects", "project.admin"]}
    )

    assert second.json() == {"tours": ["projects", "project.admin"], "news": "guides"}
    third = await tablet.patch("/v1/me/guides", json={"news": "phase-1b"})
    assert third.json()["news"] == "phase-1b"
    assert (await laptop.get("/v1/me/guides")).json() == {
        "tours": ["projects", "project.admin"],
        "news": "phase-1b",
    }


async def test_accounts_do_not_share_state(sign_in: SignIn) -> None:
    one, _ = await sign_in()
    other, _ = await sign_in()
    await one.patch("/v1/me/guides", json={"tours": ["upload"]})

    assert (await other.get("/v1/me/guides")).json() == {"tours": [], "news": None}


async def test_keys_are_short_page_keys_and_bounded(sign_in: SignIn) -> None:
    http, _ = await sign_in()

    for bad in ["Projects", "a b", "x" * 65, "patient:123", ".upload"]:
        response = await http.patch("/v1/me/guides", json={"tours": [bad]})
        assert response.status_code == 422, bad
    many = [f"page-{i}" for i in range(50)]
    for start in range(0, 200, 50):
        batch = [f"{key}.{start}" for key in many]
        assert (await http.patch("/v1/me/guides", json={"tours": batch})).status_code == 200
    full = await http.patch("/v1/me/guides", json={"tours": ["one-more"]})
    assert full.status_code == 422
    assert problem_type(full) == "too-many-guides"
    assert len((await http.get("/v1/me/guides")).json()["tours"]) == 200
