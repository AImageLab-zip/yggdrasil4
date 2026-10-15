"""Instance tables: project requests (spec §11 step 1, §13, §16).

A project request is what someone asks of the hosting operator, not project data: superadmins
read it to decide, so it is plaintext (spec §4 lists its columns). It never holds patient data.
"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import ARRAY, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from ygg_api.db import Base, IdMixin, TimestampMixin, enum_column, one_of


class RequestStatus(StrEnum):
    PENDING = "pending"
    DETAILS_REQUESTED = "details-requested"
    APPROVED = "approved"
    DECLINED = "declined"


class EthicsStatus(StrEnum):
    APPROVED = "approved"
    PENDING = "pending"
    NOT_REQUIRED = "not-required"


class Support(StrEnum):
    HOSTED = "hosted"
    ON_PREM = "on-prem"


class ProjectRequest(IdMixin, TimestampMixin, Base):
    """A request for a hosted project, or for on-prem support, from a verified address."""

    __tablename__ = "project_requests"
    __table_args__ = (
        one_of("status", RequestStatus),
        one_of("ethics", EthicsStatus),
        one_of("support", Support),
    )

    email: Mapped[str] = mapped_column(String(254), index=True)
    """The requester's address, verified by an email code; approval makes it the first admin."""
    requester_name: Mapped[str] = mapped_column(String(200))
    institution: Mapped[str] = mapped_column(String(200))
    project_title: Mapped[str] = mapped_column(String(200))
    summary: Mapped[str] = mapped_column(Text)
    modalities: Mapped[list[str]] = mapped_column(ARRAY(String(100)))
    data_volume: Mapped[str] = mapped_column(String(200))
    annotators: Mapped[int]
    ethics: Mapped[EthicsStatus] = mapped_column(enum_column(EthicsStatus))
    duration: Mapped[str] = mapped_column(String(200))
    support: Mapped[Support] = mapped_column(enum_column(Support))
    status: Mapped[RequestStatus] = mapped_column(
        enum_column(RequestStatus), default=RequestStatus.PENDING, index=True
    )
    handled_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    """The superadmin who last approved, declined or asked for details."""
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reply: Mapped[str | None] = mapped_column(Text)
    """The latest message emailed to the requester (asking for details, or declining)."""
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL")
    )
    """The shell that approval created; null again if the project is deleted."""
    locale: Mapped[str | None] = mapped_column(String(8))
    """The language of the form it was sent from: the requester's emails use it (WP-80)."""
