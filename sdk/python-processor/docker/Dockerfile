# syntax=docker/dockerfile:1
#
# Template image for a Yggdrasil processor: the SDK, one processor directory (its module, its
# `descriptor.json` and an optional `requirements.txt`) and `ygg-processor run` as the entry point.
# Build from the repository root, naming the directory and the function:
#
#   docker build -f sdk/python-processor/docker/Dockerfile \
#     --build-arg PROCESSOR=sdk/python-processor/examples/threshold \
#     --build-arg FUNCTION=threshold:process -t ygg-threshold .
#
# Run it with the settings as environment variables (YGG_PROCESSOR_ROOT is the project root the
# registration dialog shows: the trust anchor), the keys file mounted read-only and a named volume
# for the trust state (the log root and head the processor pinned):
#
#   docker run --rm --user "$(id -u):$(id -g)" \
#     -e YGG_PROCESSOR_URL=https://ygg.example.org -e YGG_PROCESSOR_ID=<registration ID> \
#     -e YGG_PROCESSOR_TOKEN=<token> -e YGG_PROCESSOR_ROOT=<project root> \
#     -v "$PWD/processor-keys.json:/secrets/processor-keys.json:ro" \
#     -v ygg-threshold-state:/state ygg-threshold

ARG PYTHON=3.13
FROM python:${PYTHON}-slim

ARG PROCESSOR
ARG FUNCTION
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

COPY sdk/python-processor /opt/yggdrasil-processor
RUN pip install "/opt/yggdrasil-processor[volumes]"

COPY ${PROCESSOR}/ /app/
RUN if [ -f /app/requirements.txt ]; then pip install -r /app/requirements.txt; fi \
    && mkdir -p /state /work /secrets && chmod 1777 /state /work

WORKDIR /app
# Decrypted inputs live under /work only while their job runs.
ENV YGG_PROCESSOR_FUNCTION=${FUNCTION} \
    YGG_PROCESSOR_DESCRIPTOR=/app/descriptor.json \
    YGG_PROCESSOR_KEYS=/secrets/processor-keys.json \
    YGG_PROCESSOR_STATE=/state/trust.json \
    YGG_PROCESSOR_WORK_DIR=/work
VOLUME ["/state"]
USER 10001
ENTRYPOINT ["ygg-processor", "run"]
