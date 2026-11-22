"""The plugin catalog's table (spec §4, docs/architecture.md §36)."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from ygg_api.db import Base, IdMixin, TimestampMixin


class PluginEntry(IdMixin, TimestampMixin, Base):
    """A third-party web plugin in the installation's catalog: its package manifest
    (`urn:ygg:schema:plugin:package:1`) and the exact bytes of its ES module, which match the
    manifest's `integrity`. Plaintext instance metadata (spec §4): program code and its
    description, never patients or keys. Enabled entries are loaded by every member's web app;
    disabled ones are kept until a superadmin removes them."""

    __tablename__ = "plugin_catalog"
    __table_args__ = (UniqueConstraint("plugin_id", "version"),)

    plugin_id: Mapped[str] = mapped_column(String(128))
    """The package's ID (`manifest.id`)."""
    version: Mapped[str] = mapped_column(String(64))
    manifest: Mapped[dict[str, Any]] = mapped_column(JSONB)
    """The package manifest as uploaded."""
    module: Mapped[bytes] = mapped_column(LargeBinary)
    """The ES module's exact bytes."""
    module_size: Mapped[int] = mapped_column(Integer)
    integrity: Mapped[str] = mapped_column(String(71))
    """`sha384-` and the base64 SHA-384 of `module`, as the manifest states it."""
    enabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When a superadmin enabled it; null while disabled."""
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    """The superadmin who added it; null once that account is deleted."""


class PluginFile(Base):
    """A file of a catalog plugin's package beside its module (contracts 1.52.0): a message
    catalog (`.json`) or an image, its exact bytes matching the integrity the package manifest
    names. Plaintext instance metadata (spec §4): program resources, never patients or keys."""

    __tablename__ = "plugin_files"

    entry_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("plugin_catalog.id", ondelete="CASCADE"), primary_key=True
    )
    name: Mapped[str] = mapped_column(String(100), primary_key=True)
    """The file's name in the package (`files[].name`)."""
    content_type: Mapped[str] = mapped_column(String(40))
    """The media type it is served with, from its extension."""
    data: Mapped[bytes] = mapped_column(LargeBinary)
    """The file's exact bytes."""
    size: Mapped[int] = mapped_column(Integer)
    integrity: Mapped[str] = mapped_column(String(71))
    """`sha384-` and the base64 SHA-384 of `data`, as the manifest states it."""


class PluginRemoval(Base):
    """What a removed catalog entry was (spec §4), kept when its row, module and files are
    deleted: the `plugin.remove` event of the instance audit chain names this entry's ID, so the
    chain can still say which package, version and code it was."""

    __tablename__ = "plugin_removals"

    entry_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    """The removed catalog entry's ID (the audit events' object)."""
    plugin_id: Mapped[str] = mapped_column(String(128))
    version: Mapped[str] = mapped_column(String(64))
    integrity: Mapped[str] = mapped_column(String(71))
    """The removed module's `sha384-` integrity."""
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    removed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    removed_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    """The superadmin who removed it; null once that account is deleted."""
