# syntax=docker/dockerfile:1
#
# The export worker image (`yggdrasil-export-worker`, WP-54e): the processor SDK with its `export`
# and `parquet` extras (pyarrow, for Parquet tables: WP-54g) and nothing else. It runs as the
# hosting server's export worker (the `export-worker` service of deploy/compose.yml:
# `ygg-export-worker bundled`), or on an institution's machine (`ygg-export-worker run`, the SDK
# README). Build from the repository root:
#
#   docker build -f deploy/docker/export-worker.Dockerfile -t yggdrasil-export-worker .
#
# Non-root (uid 10004), meant for a read-only root filesystem: everything it keeps (its keys and
# trust pins) lives in the state volume at /state, and the `worker` destination writes under a
# directory the operator mounts (--output-dir). Base images are pinned by digest and the lockfile
# is used as is (`--locked`), as for the API image.

ARG PYTHON_IMAGE=python:3.14-slim-trixie@sha256:c3e521df8b2b498a7a682e7e18676771cb80c6b75b8699af886b2d554ce40151
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.12.7@sha256:95f2aa1fe59274951cfe9b0cbc7972e879ff1004bc8945d130a32eb0dbd85945

FROM ${UV_IMAGE} AS uv

FROM ${PYTHON_IMAGE} AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /app
COPY pyproject.toml uv.lock ./
COPY apps/api/pyproject.toml apps/api/
COPY sdk/python-processor/pyproject.toml sdk/python-processor/README.md sdk/python-processor/LICENSE sdk/python-processor/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --package yggdrasil-processor --extra export --extra parquet --no-install-workspace
COPY sdk/python-processor/src sdk/python-processor/src
# A regular install (not editable): the runtime image holds the virtual environment only.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --package yggdrasil-processor --extra export --extra parquet --no-editable

FROM ${PYTHON_IMAGE}
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    YGG_EXPORT_WORKER_STATE_DIR=/state
COPY --from=build /app/.venv /app/.venv
RUN install -d -o 10004 -g 10004 -m 0700 /state \
    && ygg-export-worker descriptor > /dev/null \
    && python -c "import pyarrow.parquet" \
    && python -c "from yggdrasil_processor.export.bundled import BUNDLED_DESCRIPTOR; BUNDLED_DESCRIPTOR.read_bytes()"
USER 10004:10004
VOLUME ["/state"]
ENTRYPOINT ["ygg-export-worker"]
CMD ["bundled"]
