"""What each account has seen of the in-page guides (spec §12).

The web app offers a page's first-run tour, and the "what's new" tour after an upgrade, once per
account. The account's state follows it across devices: the first-run keys it was offered
(``projects``, ``project.admin``, ``workspace.annotator``, …), ``taken.<key>`` for each of those
tours it took (the Guide button shows a dot until then), and the ID of the last "what's new"
entry it saw. Both are plaintext account settings (spec §4): page keys and roles, nothing about
projects or patients. Browsers keep a copy as a cache and send what they learned offline.

Keys only accumulate: a change adds keys, so two devices never undo each other's. The entry ID
is replaced; its order is the web app's (``whatsNew.ts``), which sends the later of the two.
"""

from typing import Annotated

from fastapi import APIRouter
from pydantic import Field

from ygg_api.auth.models import User
from ygg_api.auth.sessions import CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.schema import ApiModel

router = APIRouter(prefix="/me/guides", tags=["me"])

MAX_TOURS = 200
"""Keys an account may hold: a few per role and page, far below this."""

GuideKey = Annotated[str, Field(pattern=r"^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$", max_length=64)]


class GuideState(ApiModel):
    """The guides the signed-in account has seen."""

    tours: list[str]
    """First-run tour keys already offered (taken or declined), and `taken.<key>` for those taken."""
    news: str | None
    """The last "what's new" entry seen; null before the account's first visit."""


class GuideStateChange(ApiModel):
    tours: Annotated[list[GuideKey], Field(max_length=50, default_factory=list)]
    """Keys to add to those already seen."""
    news: GuideKey | None = None
    """The last "what's new" entry seen now, when it changed."""


def _state(user: User) -> GuideState:
    return GuideState(tours=list(user.guide_tours), news=user.guide_news)


@router.get("")
async def get_guides(auth: CurrentAuth, db: Session) -> GuideState:
    """The guides this account has seen, on any device."""
    user = await db.get_one(User, auth.user.id)
    return _state(user)


@router.patch("")
async def change_guides(body: GuideStateChange, auth: CurrentAuth, db: Session) -> GuideState:
    """Record tours offered and the "what's new" entry seen (an account setting: not audited)."""
    user = await db.get_one(User, auth.user.id, with_for_update=True)
    tours = list(user.guide_tours)
    tours += [key for key in dict.fromkeys(body.tours) if key not in tours]
    if len(tours) > MAX_TOURS:
        raise ProblemError(422, "too-many-guides", f"An account keeps at most {MAX_TOURS} keys.")
    user.guide_tours = tours
    if body.news is not None:
        user.guide_news = body.news
    await db.commit()
    return _state(user)
