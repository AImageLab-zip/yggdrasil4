"""``ygg-export-worker``: package a project's exports (specs/export/api-v1.md).

Settings come from flags or ``YGG_EXPORT_WORKER_*`` environment variables; the token only from
the environment (``YGG_EXPORT_WORKER_TOKEN``) or a file (``--token-file``). Keys are made with
``ygg-processor keygen``; the descriptor to register is ``ygg-export-worker descriptor``'s output,
byte for byte.

    ygg-export-worker pair ABCD-2345 --url https://ygg.example.org
    ygg-export-worker descriptor > export-worker.json
    ygg-export-worker check --url https://ygg.example.org --processor <id> --root <root> …
    ygg-export-worker run --url … --processor <id> --root <root> [--output-dir /exports]

Archives go to the host's export storage (``host``, the default) and, for exports an admin sends
to the worker's own storage (``worker``), under ``--output-dir``, which the worker also cleans up
when those exports expire or are revoked. An institution runs one ``run`` process per
registration. ``pair`` registers it with the code a project admin reads out: it makes the keys if
needed, sends them with the descriptor, waits for the admin, checks the project's log against the
root it receives, keeps the token in ``<keys>.token`` and prints the ``run`` settings.

The hosting server's own worker (the `export-worker` service of deploy/compose.yml) runs
``bundled`` instead: one identity for the instance, its keys made in ``--state-dir``, announced to
the API with the instance token, acting for every registration of those keys (``.bundled``).

    ygg-export-worker bundled --url http://api:8000 --token-file /run/secrets/export_worker_token \
        --state-dir /state [--storage-endpoint http://rustfs:9000]
    ygg-export-worker health --state-dir /state
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import logging
import os
import signal
import sys
from collections.abc import Sequence
from pathlib import Path

import httpx2

from .. import __version__, telemetry
from ..cli import Config, ConfigError, add_pairing_arguments, run_pairing
from ..client import ApiError
from ..keys import KeyFileError, ProcessorKeys
from ..trust import TrustError
from .bundled import BundledWorker, StorageEndpoint, alive_age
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


def _bundled_token(args: argparse.Namespace, env: dict[str, str]) -> str:
    token_file = args.token_file or env.get(_ENV + "TOKEN_FILE")
    if token_file:
        try:
            token = Path(token_file).read_text(encoding="utf-8").strip()
        except OSError as error:
            raise ConfigError(f"cannot read {token_file}: {error.strerror}") from None
    else:
        token = env.get(_ENV + "TOKEN", "").strip()
    if not token:
        raise ConfigError(f"the instance token is missing ({_ENV}TOKEN_FILE or --token-file)")
    return token


def _state_dir(args: argparse.Namespace, env: dict[str, str]) -> Path:
    state = Path(args.state_dir or env.get(_ENV + "STATE_DIR") or "export-worker-state")
    if not state.is_dir():
        raise ConfigError(f"--state-dir {state} is not a directory (mount a volume there)")
    return state


async def _bundled(args: argparse.Namespace, env: dict[str, str], settings: WorkerSettings) -> int:
    url = args.url or env.get(_ENV + "URL")
    if not url:
        raise ConfigError(f"the API URL is missing (--url or {_ENV}URL)")
    token = _bundled_token(args, env)
    state = _state_dir(args, env)
    wait = int(args.wait if args.wait is not None else env.get(_ENV + "WAIT") or 30)
    if not 0 <= wait <= 60:
        raise ConfigError("--wait is 0 to 60 seconds")
    endpoint = args.storage_endpoint or env.get(_ENV + "STORAGE_ENDPOINT")
    agent = {"User-Agent": f"yggdrasil-export-worker/{__version__}"}
    try:
        transport = StorageEndpoint(endpoint) if endpoint else None
    except ValueError as error:
        raise ConfigError(f"--storage-endpoint: {error}") from None
    api = httpx2.AsyncClient(base_url=url.rstrip("/"), timeout=httpx2.Timeout(60.0), headers=agent)
    storage = httpx2.AsyncClient(timeout=httpx2.Timeout(300.0), headers=agent, transport=transport)
    loop = asyncio.get_running_loop()
    async with api, storage:
        worker = BundledWorker(
            token=token, state_dir=state, api=api, storage=storage, wait=wait, settings=settings
        )
        task = asyncio.ensure_future(worker.run(max_exports=1 if args.once else None))
        signals = 0

        def interrupted() -> None:
            nonlocal signals
            signals += 1
            if signals == 1:
                log.warning("stopping after the current export (again to stop at once)")
                worker.stop()
            else:
                task.cancel()

        for sig in (signal.SIGINT, signal.SIGTERM):
            with contextlib.suppress(NotImplementedError, RuntimeError):
                loop.add_signal_handler(sig, interrupted)
        try:
            await task
        except asyncio.CancelledError:
            return 130
    return 0


async def _verify(config: Config, http: httpx2.AsyncClient) -> None:
    """A paired registration checks as ``check`` checks one."""
    async with httpx2.AsyncClient(timeout=httpx2.Timeout(60.0)) as storage:
        await _worker(config, WorkerSettings(), http, storage).runner.refresh()


def _health(args: argparse.Namespace, env: dict[str, str]) -> int:
    state = Path(args.state_dir or env.get(_ENV + "STATE_DIR") or "export-worker-state")
    age = alive_age(state)
    if age is None or age > args.max_age:
        print(f"ygg-export-worker: not alive ({state})", file=sys.stderr)
        return 1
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


def plugin_descriptor(shipped: bytes) -> bytes:
    """The shipped descriptor with the formats of every installed exporter plugin added
    (``yggdrasil.exporters``), for an institution that installs its own."""
    from .plugins import discover

    document = json.loads(shipped)
    formats = list(document["formats"])
    formats += sorted(set(discover()) - set(formats))
    document["formats"] = formats
    return (json.dumps(document, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ygg-export-worker", description=__doc__.split("\n\n")[0])
    parser.add_argument("--version", action="version", version=__version__)
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    commands = parser.add_subparsers(dest="command", required=True)
    paired = commands.add_parser(
        "pair", help="register with the code a project admin gives you, then print the settings"
    )
    add_pairing_arguments(paired, _ENV, "the one shipped")
    descriptor = commands.add_parser(
        "descriptor", help="print the descriptor to register, byte for byte"
    )
    descriptor.add_argument(
        "--plugins",
        action="store_true",
        help="also list the formats of every installed exporter plugin (register this output)",
    )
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
    bundled = commands.add_parser(
        "bundled", help="the hosting server's worker: announce its keys, export for every project"
    )
    bundled.add_argument("--url", help="API base URL (YGG_EXPORT_WORKER_URL)")
    bundled.add_argument(
        "--token-file",
        help="file holding the instance token (YGG_EXPORT_WORKER_TOKEN_FILE; else "
        "YGG_EXPORT_WORKER_TOKEN)",
    )
    bundled.add_argument(
        "--state-dir",
        help="the worker's volume: its keys and trust pins (YGG_EXPORT_WORKER_STATE_DIR)",
    )
    bundled.add_argument(
        "--storage-endpoint",
        help="send presigned storage requests here, keeping their Host "
        "(YGG_EXPORT_WORKER_STORAGE_ENDPOINT; e.g. http://rustfs:9000 inside Compose)",
    )
    bundled.add_argument("--wait", type=int, help="seconds a claim waits for an export (0-60; 30)")
    bundled.add_argument("--once", action="store_true", help="exit after one export")
    bundled.add_argument(
        "--chunk-mib",
        type=int,
        help="multipart chunk size in MiB (YGG_EXPORT_WORKER_CHUNK_MIB; 64, at least 5)",
    )
    health = commands.add_parser("health", help="exit 0 if the bundled worker is alive")
    health.add_argument("--state-dir", help="the worker's volume (YGG_EXPORT_WORKER_STATE_DIR)")
    health.add_argument("--max-age", type=float, default=90.0, help="seconds (90)")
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
            sys.stdout.buffer.write(
                plugin_descriptor(DESCRIPTOR.read_bytes())
                if args.plugins
                else DESCRIPTOR.read_bytes()
            )
            sys.stdout.flush()
            return 0
        env = dict(os.environ)
        if args.command == "pair":
            return run_pairing(
                args,
                env,
                prefix=_ENV,
                kind="export-worker",
                program="ygg-export-worker",
                descriptor=DESCRIPTOR,
                verify=_verify,
                run_hint="ygg-export-worker run",
            )
        if args.command == "health":
            return _health(args, env)
        if args.command in ("bundled", "run"):
            # Traces and metrics over OTLP/HTTP when set (the `otel` extra).
            telemetry.configure(
                service="ygg-export-worker",
                version=__version__,
                endpoint=env.get("OTEL_EXPORTER_OTLP_ENDPOINT"),
            )
        if args.command == "bundled":
            return asyncio.run(_bundled(args, env, settings_from(args, env)))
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
