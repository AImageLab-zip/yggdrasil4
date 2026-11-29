"""Jobs as members create, cancel and list them (spec §10, `specs/processor/api-v1.md` §5).

Triggers run in clients, because only clients can re-seal keys (architecture §12): the
triggering member's client sends the targets, the parameters as a `GrantedPayload` and, for
per-job access, one key grant per input object (``inputs.collect`` defines them). The server
checks that the grants cover exactly those objects, each for the epoch of the object's current
key, and that the parameters were sealed under the current epoch. It stores grants and
parameters without being able to open them.

Every job and its grants are audited (`job.create`, `job.grant`); the job's input list names
each granted object, and every member can list jobs (site-scoped members, their site's), with
their outputs, failure details and log lines (ciphertext, which clients decrypt). Admins mark
failed jobs seen (`job.seen`), which takes them out of the failed-job warnings.
"""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request
from pydantic import Field
from sqlalchemy import func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit
from ygg_api.annotations import tasks
from ygg_api.annotations.models import AnnotationRevision
from ygg_api.auth.sessions import CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import InvalidParam, ProblemError
from ygg_api.processors import inputs, sessions
from ygg_api.processors.models import (
    FAILURES,
    FINAL,
    InputKind,
    Job,
    JobInput,
    JobLog,
    JobStatus,
    JobTrigger,
    Processor,
    ProcessorAccess,
    ProcessorKind,
    ProcessorStatus,
)
from ygg_api.processors.registration import manifest_entry
from ygg_api.processors.schema import (
    Epoch,
    GrantedPayload,
    JobError,
    JobOut,
    JobTarget,
    SealedPayload,
    is_none,
    outputs_of,
    utc,
)
from ygg_api.projects import epochs, log
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.projects.models import KeyWrap
from ygg_api.schema import UUID7, ApiModel, SignedStatement
from yggdrasil_processor.crypto import (
    StatementGrant,
    StatementTarget,
    Ygg1Error,
    grants_digest,
    statement_parameters,
    verify_job_statement,
)

MAX_TARGETS = 1000
MAX_ERRORS = 100
MAX_SEEN = 1000
"""Jobs one `jobs:mark-seen` request marks at most (each is audited)."""


class KeyGrant(ApiModel):
    object: uuid.UUID
    epoch: Epoch
    """The epoch of the object's current key, which the grant binds."""
    key: epochs.SealedKey
    """The object's key HPKE-sealed to the processor (purpose `object-key-grant`)."""


class JobCreateRequest(ApiModel):
    """`urn:ygg:schema:processor:api:job-create-request:1`."""

    id: UUID7
    """The job's ID, chosen by the client (YGG1 1.2): its `bound-job-parameters` and its
    statement are bound to it."""
    processor: uuid.UUID
    trigger: Annotated[JobTrigger | None, Field(exclude_if=is_none)] = None
    """What started it (contracts 1.28.0): an `on-upload` job has one target, and the server
    keeps one per processor and target (409 `job-exists`)."""
    targets: Annotated[list[JobTarget], Field(min_length=1, max_length=MAX_TARGETS)]
    grants: Annotated[list[KeyGrant], Field(max_length=inputs.MAX_INPUTS)] | None = None
    """One per input object for per-job access; absent for full-project access."""
    parameters: GrantedPayload | None = None
    session: Annotated[bool | None, Field(exclude_if=is_none)] = None
    """An interactive session (`api-v1.md` §6): the processor must be interactive and
    the job have parameters, from whose key the session key derives (YGG1 1.5 §4.4)."""
    run_tag: Annotated[str | None, Field(pattern=r"^[0-9a-f]{64}$", exclude_if=is_none)] = None
    """The run this job belongs to (contracts 1.54.0): 64 hex characters the client computes
    from the parameters under a key of the project's members, the same for the processor's jobs
    with the same parameters. The server only compares it: results of jobs with one tag replace
    each other, those of other tags stand beside them."""
    statement: SignedStatement
    """The job statement the triggering member signed (YGG1 1.3 §6.3; review finding R1-M3):
    this ID, processor, targets, parameters and grants. The processor verifies it against the
    signed log and refuses the job otherwise; the server checks that it is the caller's, a
    member's of the log, and names this request."""


class ProjectJob(JobOut):
    """A job as members list it: the contract's fields, its creator and site."""

    created_by: uuid.UUID
    site_id: uuid.UUID
    seen_at: datetime | None
    """When an admin marked the failed job seen; the failed-job warnings no longer count it."""


class JobsSeenRequest(ApiModel):
    """Exactly one of `jobIds` and `allFailed`."""

    job_ids: Annotated[list[uuid.UUID], Field(min_length=1, max_length=MAX_SEEN)] | None = None
    """These jobs, where failed or expired; the others are left as they are."""
    all_failed: Literal[True] | None = None
    """Every failed or expired job not seen yet, up to 1000 a request (`more` says whether
    others are left)."""


class JobsSeen(ApiModel):
    marked: int
    """Jobs this request marked seen; those already seen are not counted again."""
    more: bool
    """Failed jobs not seen yet are left over (`allFailed` only): send it again."""


class JobInputOut(ApiModel):
    kind: InputKind
    id: uuid.UUID
    revision: int | None
    """For annotations, the revision the job reads."""
    granted: bool
    """Whether its key was granted to the processor (per-job access)."""


class JobDetail(ProjectJob):
    inputs: list[JobInputOut]
    """Every object the job may read."""
    error: JobError | None
    """The sealed details the processor gave when it failed the job, if any."""
    parameters: GrantedPayload | None
    """The job's parameters as the triggering member sealed them: members derive their key from
    the epoch secret and check results' `parametersHash` against them (YGG1 §4.2)."""
    stated_parameters_hashes: list[str]
    """The distinct `parametersHash` values the job's result revisions state, lowercase hex: a
    member's client compares them with the HMAC of `parameters` (review finding L20)."""
    statement: SignedStatement | None
    """The job statement its triggering member signed (YGG1 1.3 §6.3); null for jobs created
    before 1.3. Its SHA-256 is what the processor's output signatures bind (§6.2)."""


class JobLogOut(ApiModel):
    """A log line as the processor sent it (`JobLogLine` of the job-log request)."""

    id: uuid.UUID
    """The object ID bound into the encryption."""
    seq: int
    time: datetime
    content: SealedPayload
    """A job log entry as a sealed `job-log` small object; open it with the epoch key."""


class JobLogPage(ApiModel):
    items: list[JobLogOut]
    next: int | None
    """Pass as `after` for the next page; null on the last."""


class JobPage(ApiModel):
    items: list[ProjectJob]
    next: str | None
    """Pass as `after` for the next page (older jobs); null on the last."""


def _project_job(row: Job, outputs: Sequence[uuid.UUID]) -> ProjectJob:
    return ProjectJob(
        **JobOut.fields_of(row, outputs),
        created_by=row.created_by,
        site_id=row.site_id,
        seen_at=utc(row.seen_at) if row.seen_at else None,
    )


def _grant_problem(slug: str, detail: str, pointers: list[str], status: int = 422) -> ProblemError:
    errors = [InvalidParam(pointer=p, detail=detail, code=slug) for p in pointers[:MAX_ERRORS]]
    return ProblemError(status, slug, detail, errors=errors)


def _check_grants(
    grants: list[KeyGrant], needed: list[inputs.InputRef]
) -> dict[uuid.UUID, KeyGrant]:
    """Grants for exactly the inputs, each for the epoch of the object's current key."""
    by_object: dict[uuid.UUID, KeyGrant] = {}
    duplicates = []
    for index, grant in enumerate(grants):
        if grant.object in by_object:
            duplicates.append(f"/body/grants/{index}/object")
        by_object[grant.object] = grant
    if duplicates:
        raise _grant_problem("duplicate-grant", "Grant each object once.", duplicates)
    wanted = {ref.id: ref for ref in needed}
    if missing := [str(ref.id) for ref in needed if ref.id not in by_object]:
        raise _grant_problem(
            "grants-missing",
            f"Grant the key of every input object; {len(missing)} missing, the first: "
            f"{', '.join(missing[:5])}.",
            ["/body/grants"],
        )
    if extra := [
        f"/body/grants/{index}/object"
        for index, grant in enumerate(grants)
        if grant.object not in wanted
    ]:
        raise _grant_problem(
            "grant-unexpected", "Grant only the keys of the job's input objects.", extra
        )
    if stale := [
        f"/body/grants/{index}/epoch"
        for index, grant in enumerate(grants)
        if grant.epoch != wanted[grant.object].epoch
    ]:
        raise _grant_problem(
            "stale-grant",
            "Grant each object's current key: the object was re-encrypted under another epoch.",
            stale,
            status=409,
        )
    return by_object


router = APIRouter(prefix="/projects/{project_id}/jobs", tags=["jobs"])


async def _check_not_triggered(
    db: AsyncSession, processor_id: uuid.UUID, target_id: uuid.UUID
) -> None:
    """409 `job-exists` when the processor already has an on-upload job on the target
    (architecture §39): a resumed upload, two tabs or two members chaining the same derived
    series start it once. The partial unique index settles a race."""
    existing = await db.scalar(
        select(Job.id).where(
            Job.processor_id == processor_id,
            Job.trigger == JobTrigger.ON_UPLOAD,
            Job.trigger_target_id == target_id,
        )
    )
    if existing is not None:
        raise ProblemError(
            409,
            "job-exists",
            f"The processor already has an on-upload job on this target: {existing}.",
        )


@router.post("", status_code=201)
async def create_job(
    body: JobCreateRequest,
    access: Annotated[ProjectAccess, allowed(Permission.JOBS_RUN, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> JobOut:
    """Queue a job for a registered processor with its targets, parameters and key grants."""
    project = access.project
    processor = await db.scalar(
        select(Processor).where(Processor.id == body.processor, Processor.project_id == project.id)
    )
    if processor is None:
        raise ProblemError(422, "unknown-processor", "The project has no such processor.")
    if processor.kind is not ProcessorKind.PROCESSOR:
        raise ProblemError(
            422, "not-a-processor", "An export worker packages exports and runs no jobs."
        )
    if processor.status is not ProcessorStatus.ACTIVE:
        raise ProblemError(409, "processor-revoked", "The processor was revoked.")
    document = await tasks.manifest(db, project.id, project.manifest_version or 0)
    entry = manifest_entry(document, processor.entry_id)
    if entry is None:
        raise ProblemError(
            409, "not-in-manifest", "The current manifest no longer enables this processor."
        )
    if len({(t.kind, t.id) for t in body.targets}) != len(body.targets):
        raise ProblemError(422, "duplicate-target", "Name each target once.")
    trigger_target: uuid.UUID | None = None
    trigger = body.trigger or JobTrigger.MANUAL
    if trigger is JobTrigger.ON_UPLOAD:
        if len(body.targets) != 1 or body.session:
            raise ProblemError(
                422, "trigger-target", "An on-upload job runs on one target and is no session."
            )
        trigger_target = body.targets[0].id
        await _check_not_triggered(db, processor.id, trigger_target)
    _check_session(processor, body)
    full = processor.access is ProcessorAccess.FULL_PROJECT
    if full and body.grants is not None:
        raise ProblemError(
            422, "grants-not-allowed", "A processor with full-project access needs no grants."
        )
    if not full and body.grants is None:
        raise ProblemError(
            422, "grants-required", "Grant the processor the key of every input object."
        )
    if body.parameters is not None:
        epochs.check_current(project, body.parameters.epoch)
    if full and await db.get(KeyWrap, (project.id, processor.id, project.epoch)) is None:
        raise ProblemError(
            409, "processor-not-keyed", "Share the current epoch key with the processor first."
        )

    if await db.get(Job, body.id) is not None:
        raise ProblemError(409, "id-taken", "Another job uses this ID.")
    site, needed = await inputs.collect(db, access, processor.descriptor, body.targets, entry)
    grants = _check_grants(body.grants, needed) if body.grants is not None else {}
    await _check_statement(db, project.id, auth.user.id, body)
    job = Job(
        run_tag=bytes.fromhex(body.run_tag) if body.run_tag else None,
        id=body.id,
        project_id=project.id,
        processor_id=processor.id,
        created_by=auth.user.id,
        site_id=site,
        status=JobStatus.QUEUED,
        targets=[target.model_dump(mode="json") for target in body.targets],
        parameters=body.parameters.model_dump(mode="json", by_alias=True)
        if body.parameters
        else None,
        statement=body.statement.statement,
        statement_signature=body.statement.signature,
        session=bool(body.session),
        trigger=trigger,
        trigger_target_id=trigger_target,
    )
    db.add(job)
    try:
        await db.flush()
    except IntegrityError:
        # Another client's on-upload job of this processor on this target committed first.
        raise ProblemError(
            409, "job-exists", "The processor already has an on-upload job on this target."
        ) from None
    if needed:
        await db.execute(
            insert(JobInput),
            [
                {
                    "job_id": job.id,
                    "object_id": ref.id,
                    "kind": ref.kind,
                    "revision": ref.revision,
                    "epoch": grants[ref.id].epoch if grants else None,
                    "grant": grants[ref.id].key if grants else None,
                }
                for ref in needed
            ],
        )
    await audit.append(
        db,
        audit.AuditAction.JOB_CREATE,
        actor_id=auth.user.id,
        object_id=job.id,
        project_id=project.id,
        site_id=job.site_id,
    )
    if grants:
        await audit.append(
            db,
            audit.AuditAction.JOB_GRANT,
            actor_id=auth.user.id,
            object_id=job.id,
            project_id=project.id,
            site_id=job.site_id,
        )
    await db.commit()
    await db.refresh(job)
    return await JobOut.load(db, job)


def _check_session(processor: Processor, body: JobCreateRequest) -> None:
    """A session needs an interactive processor (descriptor `interaction`), one series and
    parameters; a processor that only runs sessions takes no other job."""
    descriptor = processor.descriptor
    triggers = set(descriptor.get("triggers") or [])
    interactive = "interactive" in triggers and isinstance(descriptor.get("interaction"), dict)
    if not body.session:
        if not triggers - {"interactive"}:
            raise ProblemError(
                422,
                "interactive-only",
                "This processor only runs interactive sessions.",
                errors=[InvalidParam(pointer="/body/session", detail="must be true", code="value")],
            )
        return
    if not interactive or processor.access is not ProcessorAccess.PER_JOB:
        raise ProblemError(
            422,
            "not-interactive",
            "This processor does not run interactive sessions.",
            errors=[InvalidParam(pointer="/body/session", detail="not interactive", code="value")],
        )
    if len(body.targets) != 1 or body.targets[0].kind != "series":
        raise ProblemError(
            422,
            "session-target",
            "A session runs on one series.",
            errors=[InvalidParam(pointer="/body/targets", detail="one series", code="value")],
        )
    if body.parameters is None:
        raise ProblemError(
            422,
            "parameters-required",
            "A session needs parameters: its key derives from theirs.",
            errors=[InvalidParam(pointer="/body/parameters", detail="required", code="required")],
        )


async def _check_statement(
    db: AsyncSession, project_id: uuid.UUID, caller: uuid.UUID, body: JobCreateRequest
) -> None:
    """The job statement must name this job as the request does, and be signed by the caller as
    a member of the replayed log (YGG1 1.3 §6.3). Defence in depth: the processor verifies it
    against its own replay, whatever the server says."""
    state = await log.log_state(db, project_id)
    if state is None:
        raise ProblemError(409, "log-missing", "The project has no signed log.")
    parameters = body.parameters
    try:
        statement = verify_job_statement(
            state,
            body.statement.statement,
            body.statement.signature,
            job_id=str(body.id),
            processor_id=str(body.processor),
            targets=[StatementTarget(target.kind, str(target.id)) for target in body.targets],
            parameters=None
            if parameters is None
            else statement_parameters(str(parameters.id), parameters.epoch, parameters.ciphertext),
            grants=None
            if body.grants is None
            else grants_digest(
                StatementGrant(str(grant.object), grant.epoch, grant.key) for grant in body.grants
            ),
        )
    except Ygg1Error as error:
        raise ProblemError(
            422,
            "invalid-statement",
            f"The job statement does not verify: {error}",
            errors=[
                InvalidParam(pointer="/body/statement", detail=str(error), code="invalid-statement")
            ],
        ) from None
    if statement.signer != str(caller):
        raise ProblemError(
            422,
            "invalid-statement",
            "The job statement is not the caller's.",
            errors=[
                InvalidParam(
                    pointer="/body/statement", detail="Another member signed it.", code="signer"
                )
            ],
        )


async def _job(db: Session, access: ProjectAccess, job_id: uuid.UUID, *, lock: bool = False) -> Job:
    query = select(Job).where(Job.id == job_id, Job.project_id == access.project.id)
    if access.site_scope is not None:
        query = query.where(Job.site_id == access.site_scope)
    if lock:
        query = query.with_for_update()
    row = await db.scalar(query)
    if row is None:
        raise ProblemError(404, "not-found", "No such job.")
    return row


@router.post("/{job_id}:cancel")
async def cancel_job(
    job_id: uuid.UUID,
    access: Annotated[ProjectAccess, allowed(Permission.PROJECT_READ)],
    auth: CurrentAuth,
    db: Session,
    request: Request,
) -> JobOut:
    """Cancel a job that has not ended; its creator or an admin may. A processor holding its
    lease learns it from its next heartbeat and must stop."""
    job = await _job(db, access, job_id, lock=True)
    access.demand(
        Permission.JOBS_RUN if job.created_by == auth.user.id else Permission.PROCESSORS_MANAGE
    )
    if job.status in FINAL:
        raise ProblemError(409, "job-final", f"The job already ended: {job.status.value}.")
    job.status = JobStatus.CANCELLED
    await audit.append(
        db,
        audit.AuditAction.JOB_CANCEL,
        actor_id=auth.user.id,
        object_id=job.id,
        project_id=access.project.id,
        site_id=job.site_id,
    )
    await db.commit()
    if job.session:
        # Both sockets close now rather than at their next check.
        await sessions.notify_ended(request.app.state.sessions, job.id, "cancelled")
    await db.refresh(job)
    return await JobOut.load(db, job)


@router.post(":mark-seen")
async def mark_jobs_seen(
    body: JobsSeenRequest,
    access: Annotated[ProjectAccess, allowed(Permission.PROCESSORS_MANAGE)],
    auth: CurrentAuth,
    db: Session,
) -> JobsSeen:
    """Mark failed (and expired) jobs seen, so that the failed-job warnings stop counting them;
    other jobs and those already seen are left as they are. Each job marked is audited
    (`job.seen`)."""
    if (body.job_ids is None) == (body.all_failed is None):
        raise ProblemError(
            422,
            "validation",
            "Give either jobIds or allFailed.",
            errors=[
                InvalidParam(pointer="/body", detail="one of jobIds, allFailed", code="one-of")
            ],
        )
    query = select(Job.id, Job.site_id).where(
        Job.project_id == access.project.id, Job.status.in_(FAILURES), Job.seen_at.is_(None)
    )
    if access.site_scope is not None:
        query = query.where(Job.site_id == access.site_scope)
    if body.job_ids is not None:
        query = query.where(Job.id.in_(body.job_ids))
    # Locked, so that two requests at once mark (and audit) each job once.
    rows = (await db.execute(query.order_by(Job.id).limit(MAX_SEEN + 1).with_for_update())).all()
    more, rows = len(rows) > MAX_SEEN, rows[:MAX_SEEN]
    if rows:
        await db.execute(
            update(Job)
            .where(Job.id.in_([row.id for row in rows]))
            # `updated` stays the time the job's state last changed.
            .values(seen_at=func.now(), seen_by=auth.user.id, updated_at=Job.updated_at)
        )
    for row in rows:
        await audit.append(
            db,
            audit.AuditAction.JOB_SEEN,
            actor_id=auth.user.id,
            object_id=row.id,
            project_id=access.project.id,
            site_id=row.site_id,
        )
    await db.commit()
    return JobsSeen(marked=len(rows), more=more)


@router.get("")
async def list_jobs(
    access: Annotated[ProjectAccess, allowed(Permission.PROJECT_READ)],
    db: Session,
    processor: Annotated[uuid.UUID | None, Query(description="Only this processor's.")] = None,
    status: Annotated[
        list[JobStatus] | None, Query(description="Only jobs in one of these states.")
    ] = None,
    created_from: Annotated[
        datetime | None,
        Query(alias="createdFrom", description="Only jobs created at or after this time."),
    ] = None,
    created_to: Annotated[
        datetime | None,
        Query(alias="createdTo", description="Only jobs created before this time."),
    ] = None,
    seen: Annotated[
        bool | None,
        Query(description="Only jobs an admin marked seen (true), or only the others (false)."),
    ] = None,
    after: Annotated[uuid.UUID | None, Query(description="`next` of the previous page.")] = None,
    limit: Annotated[int, Query(ge=1, le=1000)] = 100,
) -> JobPage:
    """The project's jobs, newest first, a page at a time (pass `next` back as `after`), with
    the filters ANDed. Times without a zone are refused."""
    for name, value in (("createdFrom", created_from), ("createdTo", created_to)):
        if value is not None and value.tzinfo is None:
            raise ProblemError(
                422,
                "validation",
                "Times need a zone.",
                errors=[
                    InvalidParam(pointer=f"/query/{name}", detail="no time zone", code="naive")
                ],
            )
    query = select(Job).where(Job.project_id == access.project.id)
    if access.site_scope is not None:
        query = query.where(Job.site_id == access.site_scope)
    if processor is not None:
        query = query.where(Job.processor_id == processor)
    if status:
        query = query.where(Job.status.in_(status))
    if created_from is not None:
        query = query.where(Job.created_at >= created_from)
    if created_to is not None:
        query = query.where(Job.created_at < created_to)
    if seen is not None:
        query = query.where(Job.seen_at.is_not(None) if seen else Job.seen_at.is_(None))
    if after is not None:
        query = query.where(Job.id < after)
    rows = list(await db.scalars(query.order_by(Job.id.desc()).limit(limit + 1)))
    more = len(rows) > limit
    rows = rows[:limit]
    outputs = await outputs_of(db, (row.id for row in rows))
    return JobPage(
        items=[_project_job(row, outputs[row.id]) for row in rows],
        next=str(rows[-1].id) if more else None,
    )


@router.get("/{job_id}")
async def get_job(
    job_id: uuid.UUID,
    access: Annotated[ProjectAccess, allowed(Permission.PROJECT_READ)],
    db: Session,
) -> JobDetail:
    """A job with every object it may read."""
    job = await _job(db, access, job_id)
    rows = await db.scalars(
        select(JobInput).where(JobInput.job_id == job.id).order_by(JobInput.object_id)
    )
    outputs = await outputs_of(db, [job.id])
    stated = await db.scalars(
        select(AnnotationRevision.parameters_hash)
        .where(
            AnnotationRevision.job_id == job.id,
            AnnotationRevision.project_id == job.project_id,
            AnnotationRevision.parameters_hash.is_not(None),
        )
        .distinct()
    )
    return JobDetail(
        **_project_job(job, outputs[job.id]).model_dump(),
        error=JobError.model_validate(job.error) if job.error else None,
        parameters=GrantedPayload.model_validate(job.parameters) if job.parameters else None,
        stated_parameters_hashes=sorted(h.hex() for h in stated if h is not None),
        statement=None
        if job.statement is None or job.statement_signature is None
        else SignedStatement(statement=job.statement, signature=job.statement_signature),
        inputs=[
            JobInputOut(
                kind=row.kind,
                id=row.object_id,
                revision=row.revision,
                granted=row.grant is not None,
            )
            for row in rows
        ],
    )


@router.get("/{job_id}/logs")
async def list_job_logs(
    job_id: uuid.UUID,
    access: Annotated[ProjectAccess, allowed(Permission.PROJECT_READ)],
    db: Session,
    after: Annotated[int | None, Query(ge=0, description="Lines after this `seq`.")] = None,
    limit: Annotated[int, Query(ge=1, le=1000)] = 500,
) -> JobLogPage:
    """A job's log lines in `seq` order, as ciphertext; clients decrypt them."""
    job = await _job(db, access, job_id)
    query = select(JobLog).where(JobLog.job_id == job.id)
    if after is not None:
        query = query.where(JobLog.seq > after)
    rows = list(await db.scalars(query.order_by(JobLog.seq).limit(limit + 1)))
    more = len(rows) > limit
    rows = rows[:limit]
    return JobLogPage(
        items=[
            JobLogOut(
                id=row.id,
                seq=row.seq,
                time=utc(row.time),
                content=SealedPayload(
                    epoch=row.epoch,
                    sealed_key=row.sealed_key,
                    ciphertext=row.ciphertext,
                    signature=row.signature,
                ),
            )
            for row in rows
        ],
        next=rows[-1].seq if more else None,
    )
