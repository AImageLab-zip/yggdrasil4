"""The account's profile and its acceptance of the research-use terms (spec §4, §9).

Every account gives a given name, a family name, an affiliation type and an institution, and
accepts the current version of the research-use terms, before the web app lets it in. Both are
plaintext account data (spec §4): the operator needs to know who uses a research platform, and
the record of which terms each person accepted, and when, is kept for every version
(``terms_acceptances``). The account row keeps the latest acceptance, which `Me` reports.

A new version of the terms (`TERMS_VERSION`, with the text the web app shows) asks every account
to accept again at its next visit; a superadmin announces it beforehand with the terms notice
(``instance.legal``). The server does not refuse other routes to an account that has not
accepted: the web app's guard asks first, and the record says what was accepted.
"""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter
from pydantic import Field
from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert

from ygg_api.auth.models import TermsAcceptance, User
from ygg_api.auth.sessions import CurrentAuth
from ygg_api.auth.users import TERMS_VERSION, AccountProfile
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.schema import ApiModel

router = APIRouter(prefix="/me", tags=["me"])


class TermsAccept(ApiModel):
    version: Annotated[str, Field(min_length=1, max_length=32)]
    """The version of the terms the person read: it must be the one in force."""


class TermsState(ApiModel):
    version: str
    accepted_at: datetime


@router.put("/profile")
async def set_profile(body: AccountProfile, auth: CurrentAuth, db: Session) -> AccountProfile:
    """Give or change the account's profile (an account setting: not audited)."""
    await db.execute(
        update(User)
        .where(User.id == auth.user.id)
        .values(
            given_name=body.given_name,
            family_name=body.family_name,
            affiliation=body.affiliation,
            institution=body.institution,
        )
    )
    await db.commit()
    return body


@router.post("/terms")
async def accept_terms(body: TermsAccept, auth: CurrentAuth, db: Session) -> TermsState:
    """Accept the research-use terms in force. Refused (409 `terms-outdated`) for any other
    version: the page showed older terms and must load the new ones. Accepting again keeps the
    first acceptance's time."""
    if body.version != TERMS_VERSION:
        raise ProblemError(
            409, "terms-outdated", "These are not the terms in force: reload to read them."
        )
    timestamp = datetime.now(UTC)
    await db.execute(
        insert(TermsAcceptance)
        .values(user_id=auth.user.id, version=TERMS_VERSION, accepted_at=timestamp)
        .on_conflict_do_nothing(index_elements=[TermsAcceptance.user_id, TermsAcceptance.version])
    )
    accepted = await db.get_one(TermsAcceptance, (auth.user.id, TERMS_VERSION))
    await db.execute(
        update(User)
        .where(User.id == auth.user.id)
        .values(terms_version=TERMS_VERSION, terms_accepted_at=accepted.accepted_at)
    )
    await db.commit()
    return TermsState(version=TERMS_VERSION, accepted_at=accepted.accepted_at)
