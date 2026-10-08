"""The instance token of the hosting server's export worker and its announced keys (WP-54e).

Kept apart from the routes (`exports.bundled`) so that the processor API's authentication can
accept the instance token without importing them.
"""

import hashlib
import hmac

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.errors import ProblemError
from ygg_api.exports.models import BundledWorker
from ygg_api.processors.models import Deployment, Processor
from ygg_api.settings import Settings


def token_matches(settings: Settings, token: str) -> bool:
    """Whether ``token`` is ``YGG_EXPORT_WORKER_TOKEN``, compared as SHA-256 in constant time."""
    configured = settings.export_worker_token
    if configured is None:
        return False
    expected = hashlib.sha256(configured.get_secret_value().encode()).digest()
    return hmac.compare_digest(hashlib.sha256(token.encode()).digest(), expected)


async def announced(db: AsyncSession) -> BundledWorker | None:
    """What the bundled worker last announced, if it ever did."""
    return await db.scalar(
        select(BundledWorker).execution_options(populate_existing=True).where(BundledWorker.id == 1)
    )


def holds_keys(worker: Processor, bundled: BundledWorker | None) -> bool:
    """Whether the bundled worker holds the registration's private keys: it announced the same
    public keys."""
    return (
        bundled is not None
        and worker.x25519_public == bundled.x25519_public
        and worker.ed25519_public == bundled.ed25519_public
    )


def runs_descriptor(worker: Processor, bundled: BundledWorker | None) -> bool:
    """Whether the bundled worker runs with the descriptor the registration signed: a new
    version of the worker (other formats, WP-54g) announces other descriptor bytes, and its
    trust check refuses a record that commits to the old ones."""
    return (
        bundled is not None
        and worker.descriptor_sha256 == hashlib.sha256(bundled.descriptor_bytes).digest()
    )


def is_stale(worker: Processor, bundled: BundledWorker | None) -> bool:
    """A `bundled` registration whose keys the bundled worker no longer announces (it lost its
    volume and made new ones), or whose descriptor it no longer runs (it was upgraded): nothing
    can package its exports until an admin registers the worker again."""
    return worker.deployment is Deployment.BUNDLED and not (
        holds_keys(worker, bundled) and runs_descriptor(worker, bundled)
    )


def stale_problem() -> ProblemError:
    return ProblemError(
        409,
        "export-worker-stale",
        "The hosting server's export worker has new keys or a new version since this "
        "registration: an admin must register it again.",
    )
