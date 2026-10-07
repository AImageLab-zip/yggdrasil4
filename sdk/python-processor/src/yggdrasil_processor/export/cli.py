"""``ygg-export-worker``: package a project's exports (specs/export/api-v1.md).

Settings come from flags or ``YGG_EXPORT_WORKER_*`` environment variables; the token only from
the environment (``YGG_EXPORT_WORKER_TOKEN``) or a file (``--token-file``). Keys are made with
``ygg-processor keygen``; the descriptor to register is ``ygg-export-worker descriptor``'s output,
byte for byte.

    ygg-export-worker descriptor > export-worker.json
    ygg-export-worker check --url https://ygg.example.org --processor <id> --root <root> …
    ygg-export-worker run --url … --processor <id> --root <root> [--output-dir /exports]

Archives go to the host's export storage (``host``, the default) and, for exports an admin sends
to the worker's own storage (``worker``), under ``--output-dir``, which the worker also cleans up
when those exports expire or are revoked.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import signal
import sys
from collections.abc import Sequence
from pathlib import Path

import httpx2

from .. import __version__
from ..cli import Config, ConfigError
from ..client import ApiError
from ..keys import KeyFileError, ProcessorKeys
from ..trust import TrustError
from .worker import DESCRIPTOR, ExportWorker, WorkerSettings

__all__ = ["main"]

log = logging.getLogger("yggdrasil_processor")

_ENV = "YGG_EXPORT_WORKER_"
_MIB = 1 << 20


def _integer(args: argparse.Namespace, env: dict[str, str], name: str) -> int | None:
    value = getattr(args, name, None)
    if value is None:
        value = env.get(_ENV + name.upper())
    if value in (None, ""):
        return None
    try:
        return int(value)
    except ValueError:
        raise ConfigError(f"--{name.replace('_', '-')} is a whole number") from None


def settings_from(args: argparse.Namespace, env: dict[str, str]) -> WorkerSettings:
    output = getattr(args, "output_dir", None) or env.get(_ENV + "OUTPUT_DIR")
    defaults = WorkerSettings()
    chunk_mib = _integer(args, env, "chunk_mib")
    part_bytes = _integer(args, env, "part_max_bytes")
    part_entries = _integer(args, env, "part_max_entries")
    if chunk_mib is not None and not 5 <= chunk_mib <= 5120:
        raise ConfigError("--chunk-mib is 5 to 5120")
    output_dir = Path(output) if output else None
    if output_dir is not None and not output_dir.is_dir():
        raise ConfigError(f"--output-dir {output_dir} is not a directory")
    return WorkerSettings(
        output_dir=output_dir,
        chunk_bytes=chunk_mib * _MIB if chunk_mib else defaults.chunk_bytes,
        part_max_bytes=part_bytes or defaults.part_max_bytes,
        part_max_entries=part_entries or defaults.part_max_entries,
    )


def _worker(
    config: Config, settings: WorkerSettings, http: httpx2.AsyncClient, storage: httpx2.AsyncClient
) -> ExportWorker:
    try:
        keys = ProcessorKeys.load(config.keys)
        descriptor = config.descriptor.read_bytes()
    except OSError as error:
        raise ConfigError(f"cannot read {config.descriptor}: {error.strerror}") from None
    try:
        return ExportWorker(
            processor_id=config.processor_id,
            token=config.token,
            keys=keys,
            descriptor=descriptor,
            state_path=config.state,
            api=http,
            root=config.root,
            tofu=config.tofu,
            storage=storage,
            wait=config.wait,
            settings=settings,
        )
    except ValueError as error:
        raise ConfigError(f"{config.descriptor}: {error}") from None


def _clients(config: Config) -> tuple[httpx2.AsyncClient, httpx2.AsyncClient]:
    agent = {"User-Agent": f"yggdrasil-export-worker/{__version__}"}
    api = httpx2.AsyncClient(base_url=config.url, timeout=httpx2.Timeout(60.0), headers=agent)
    # Presigned storage URLs are absolute and carry their own authorization.
    storage = httpx2.AsyncClient(timeout=httpx2.Timeout(300.0), headers=agent)
    return api, storage


async def _check(config: Config, settings: WorkerSettings) -> int:
    api, storage = _clients(config)
    async with api, storage:
        worker = _worker(config, settings, api, storage)
        context = await worker.runner.refresh()
    verified = context.verified
    print(
        json.dumps(
            {
                "exportWorker": config.processor_id,
                "project": verified.project,
                "epoch": verified.epoch,
                "descriptor": context.raw["processor"].get("descriptor"),
                "destinations": sorted(worker.destinations),
                "outputDir": str(settings.output_dir) if settings.output_dir else None,
            },
            indent=2,
        )
    )
    return 0


async def _run(config: Config, settings: WorkerSettings, once: bool) -> int:
    loop = asyncio.get_running_loop()
    api, storage = _clients(config)
    async with api, storage:
        worker = _worker(config, settings, api, storage)
        task = asyncio.ensure_future(worker.run(max_exports=1 if once else None))
        signals = 0

        def interrupted() -> None:
            nonlocal signals
            signals += 1
            if signals == 1:
                log.warning("stopping after the current export (again to stop at once)")
                worker.stop()
            else:
                log.warning("stopping now; an export in progress returns to the queue")
                task.cancel()

        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, interrupted)
            except (NotImplementedError, RuntimeError):  # Windows
                signal.signal(sig, lambda *_: loop.call_soon_threadsafe(interrupted))
        try:
            await task
        except asyncio.CancelledError:
            return 130
    return 0


def _connection(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--url", help="API base URL (YGG_EXPORT_WORKER_URL)")
    parser.add_argument("--processor", help="registration ID (YGG_EXPORT_WORKER_ID)")
    parser.add_argument(
        "--token-file", help="file holding the token (else YGG_EXPORT_WORKER_TOKEN)"
    )
    parser.add_argument("--keys", help="keys file (YGG_EXPORT_WORKER_KEYS; processor-keys.json)")
    parser.add_argument(
        "--descriptor",
        help="the registered descriptor (YGG_EXPORT_WORKER_DESCRIPTOR; the one shipped)",
    )
    parser.add_argument(
        "--state",
        help="trust state file (YGG_EXPORT_WORKER_STATE; <keys>.trust.json beside the keys)",
    )
    parser.add_argument(
        "--root",
        help="the project's root, the trust anchor the registration dialog shows "
        "(YGG_EXPORT_WORKER_ROOT; required unless --tofu)",
    )
    parser.add_argument(
        "--tofu",
        action="store_true",
        default=None,
        help="trust the project's log on first use, without a root (YGG_EXPORT_WORKER_TOFU=1)",
    )
    parser.add_argument(
        "--output-dir",
        help="where archives of the `worker` destination go (YGG_EXPORT_WORKER_OUTPUT_DIR); "
        "without it the worker writes only to the host",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ygg-export-worker", description=__doc__.split("\n\n")[0])
    parser.add_argument("--version", action="version", version=__version__)
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("descriptor", help="print the descriptor to register, byte for byte")
    check = commands.add_parser("check", help="verify the registration and the project's log")
    _connection(check)
    run = commands.add_parser("run", help="claim and package exports")
    _connection(run)
    run.add_argument("--wait", type=int, help="seconds a claim waits for an export (0-60; 30)")
    run.add_argument("--once", action="store_true", help="exit after one export")
    run.add_argument(
        "--chunk-mib",
        type=int,
        help="multipart chunk size in MiB (YGG_EXPORT_WORKER_CHUNK_MIB; 64, at least 5)",
    )
    run.add_argument(
        "--part-max-bytes",
        type=int,
        help="archive part size when a lease names none (YGG_EXPORT_WORKER_PART_MAX_BYTES)",
    )
    run.add_argument(
        "--part-max-entries",
        type=int,
        help="entries per archive part when a lease names none "
        "(YGG_EXPORT_WORKER_PART_MAX_ENTRIES)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    logging.getLogger("httpx2").setLevel(logging.WARNING)
    try:
        if args.command == "descriptor":
            sys.stdout.buffer.write(DESCRIPTOR.read_bytes())
            sys.stdout.flush()
            return 0
        env = dict(os.environ)
        config = Config.from_args(args, env, prefix=_ENV, descriptor=DESCRIPTOR)
        settings = settings_from(args, env)
        if args.command == "check":
            return asyncio.run(_check(config, settings))
        return asyncio.run(_run(config, settings, args.once))
    except (ConfigError, KeyFileError) as error:
        print(f"ygg-export-worker: {error}", file=sys.stderr)
        return 2
    except TrustError as error:
        print(f"ygg-export-worker: refusing to export: {error}", file=sys.stderr)
        return 3
    except ApiError as error:
        print(f"ygg-export-worker: {error}", file=sys.stderr)
        return 4
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
