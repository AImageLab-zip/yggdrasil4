# syntax=docker/dockerfile:1
#
# The API image: the FastAPI server (`uvicorn`), the job worker (`ygg-worker`) and `ygg-admin`,
# with the public contracts (`specs/`) and the built-in modality descriptors the API reads at run
# time (architecture §3). Build from the repository root:
#
#   docker build -f deploy/docker/api.Dockerfile --build-arg YGG_VERSION=0.1.0 -t yggdrasil-api .
#
# Base images are pinned by digest and the lockfile is used as is (`--locked`), so a rebuild of a
# tagged commit installs the same packages (docs: "Reproducible builds").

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
# Dependencies first, in their own layer: they change less often than the code.
COPY pyproject.toml uv.lock ./
COPY apps/api/pyproject.toml apps/api/
COPY sdk/python-processor/pyproject.toml sdk/python-processor/README.md sdk/python-processor/LICENSE sdk/python-processor/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --package ygg-api --no-install-workspace
# The workspace packages stay editable installs of /app/apps/api/src and the SDK's src:
# `ygg_api.contracts` finds `specs/` and `plugins/` from its own path in the repository layout.
COPY apps/api/src apps/api/src
COPY sdk/python-processor/src sdk/python-processor/src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --package ygg-api

FROM ${PYTHON_IMAGE}
ARG YGG_VERSION=0.0.0
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    YGG_VERSION=${YGG_VERSION}
WORKDIR /app
COPY --from=build /app /app
COPY specs specs
COPY plugins/modality-forms/descriptor.json plugins/modality-forms/
COPY plugins/modality-image2d/descriptor.json plugins/modality-image2d/
COPY plugins/modality-volume/descriptor.json plugins/modality-volume/
# Fails the build if the contracts or descriptors are missing or invalid.
RUN python -c "from ygg_api import contracts; contracts.validator(contracts.MANIFEST); \
assert contracts.modality_descriptors()"
USER 10001:10001
EXPOSE 8000
# Behind the reverse proxy (deploy/compose.yml), which sets X-Forwarded-For: uvicorn trusts it
# only from YGG_FORWARDED_ALLOW_IPS, so rate limits and sign-in records see the client's address.
CMD ["sh", "-c", "exec uvicorn ygg_api.app:create_app --factory --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips \"${YGG_FORWARDED_ALLOW_IPS:-127.0.0.1}\" --workers \"${YGG_API_WORKERS:-2}\" --no-server-header"]
