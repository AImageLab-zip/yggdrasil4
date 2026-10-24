"""Bodies shared by the member and processor routes, shaped as `specs/processor/api/` defines.

Contract tests validate requests and responses against those schemas, so models here must not
add members to the contract's payloads; member-only listings extend them in their own models.
"""

import uuid
from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime
from typing import Annotated, Any

from pydantic import Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.annotations.models import TargetKind
from ygg_api.processors.models import (
    Job,
    JobOutput,
    JobStatus,
    JobTrigger,
    Processor,
    ProcessorAccess,
    ProcessorStatus,
)
from ygg_api.projects.epochs import SealedKey
from ygg_api.schema import UUID7, ApiModel, Base64Bytes, OutputSignature, byte_length

LocalId = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")]
Epoch = Annotated[int, Field(ge=1, le=2**32 - 1)]
MAX_SMALL_OBJECT_BYTES = 256 * 1024
"""Parameters and error details: small objects of at most this many bytes."""


def utc(moment: datetime) -> datetime:
    """Timestamps leave in UTC, which serializes with the `Z` the contract's pattern wants."""
    return moment.astimezone(UTC)


def is_none(value: object) -> bool:
    return value is None


class JobTarget(ApiModel):
    """`Target` in specs/common."""

    kind: TargetKind
    id: UUID7


class GrantedPayload(ApiModel):
    """An object a member's client encrypted for one job: a small object under its key (derived
    from the epoch secret since YGG1 1.1), that key sealed to the processor
    (`bound-object-key-grant`)."""

    id: UUID7
    epoch: Epoch
    key: SealedKey
    ciphertext: Annotated[Base64Bytes, byte_length(1, MAX_SMALL_OBJECT_BYTES)]


class SealedPayload(ApiModel):
    """An object a processor wrote: a small object under a random key sealed to `pk_e`, with the
    processor's output signature (absent only on objects written before outputs were signed)."""

    epoch: Epoch
    sealed_key: SealedKey
    ciphertext: Annotated[Base64Bytes, byte_length(1, MAX_SMALL_OBJECT_BYTES)]
    signature: Annotated[OutputSignature | None, Field(exclude_if=is_none)] = None


class SignedPayload(SealedPayload):
    """A `SealedPayload` a processor sends: the signature is required (YGG1 1.1 §6.2), although
    the contract keeps it optional for 1.0 documents (422 `validation` without it)."""

    signature: OutputSignature


class JobError(ApiModel):
    """A failure's details (`JobError` of the fail request)."""

    id: UUID7
    """The object ID bound into the encryption."""
    content: SealedPayload
    """A job log entry with level `error`, as a sealed `job-log` small object."""


class SignedJobError(JobError):
    """A `JobError` a processor sends: signed."""

    content: SignedPayload


class DescriptorRef(ApiModel):
    id: str
    version: str


class ProcessorOut(ApiModel):
    """A registered processor (`urn:ygg:schema:processor:api:processor:1`)."""

    id: uuid.UUID
    """The registration ID; the processor routes take it in their path."""
    project: uuid.UUID
    processor: str
    """The processor entry of the manifest."""
    descriptor: DescriptorRef
    access: ProcessorAccess
    status: ProcessorStatus
    created: datetime

    @classmethod
    def fields_of(cls, row: Processor) -> dict[str, Any]:
        return {
            "id": row.id,
            "project": row.project_id,
            "processor": row.entry_id,
            "descriptor": DescriptorRef(id=row.descriptor["id"], version=row.descriptor["version"]),
            "access": row.access,
            "status": row.status,
            "created": utc(row.created_at),
        }

    @classmethod
    def of(cls, row: Processor) -> ProcessorOut:
        return cls(**cls.fields_of(row))


class JobOut(ApiModel):
    """A job (`urn:ygg:schema:processor:api:job:1`)."""

    id: uuid.UUID
    processor: uuid.UUID
    status: JobStatus
    targets: list[JobTarget]
    outputs: list[uuid.UUID]
    """Annotations and assets the job wrote, in the order it requested or posted them."""
    created: datetime
    updated: datetime
    session: bool = False
    """An interactive session (`api-v1.md` §6)."""
    trigger: JobTrigger = JobTrigger.MANUAL
    """What started it (contracts 1.28.0)."""

    @classmethod
    def fields_of(cls, row: Job, outputs: Sequence[uuid.UUID] = ()) -> dict[str, Any]:
        return {
            "id": row.id,
            "processor": row.processor_id,
            "status": row.status,
            "targets": [JobTarget.model_validate(target) for target in row.targets],
            "outputs": list(outputs),
            "created": utc(row.created_at),
            "updated": utc(row.updated_at),
            "session": row.session,
            "trigger": row.trigger,
        }

    @classmethod
    async def load(cls, db: AsyncSession, row: Job) -> JobOut:
        return cls(**cls.fields_of(row, (await outputs_of(db, [row.id]))[row.id]))


async def outputs_of(
    db: AsyncSession, job_ids: Iterable[uuid.UUID]
) -> defaultdict[uuid.UUID, list[uuid.UUID]]:
    """The IDs of the objects each job wrote."""
    found: defaultdict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    ids = list(job_ids)
    if not ids:
        return found
    rows = await db.execute(
        select(JobOutput.job_id, JobOutput.object_id)
        .where(JobOutput.job_id.in_(ids))
        .order_by(JobOutput.created_at, JobOutput.object_id)
    )
    for job_id, object_id in rows:
        found[job_id].append(object_id)
    return found
