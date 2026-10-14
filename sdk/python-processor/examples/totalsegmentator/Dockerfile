# syntax=docker/dockerfile:1
#
# TotalSegmentator as a Yggdrasil processor, with its weights in the image (no download at run
# time) and its usage statistics switched off. Build from the repository root:
#
#   docker build -f sdk/python-processor/examples/totalsegmentator/Dockerfile -t ygg-totalseg .
#
# CPU-only PyTorch by default. For a GPU image pass a CUDA wheel index, for example
# `--build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu126`, and run with `--gpus all`.
# `--build-arg TASKS=total_fast` keeps only the 3 mm weights of `total` (the `fast` parameter's default);
# the default also has `craniofacial_structures` (descriptor-craniofacial.json).
# README.md has the manual test.

FROM python:3.12-slim

ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
ARG TOTALSEGMENTATOR=2.18.0
ARG TASKS="total_fast total craniofacial_structures"
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    TOTALSEG_HOME_DIR=/opt/totalsegmentator

# torchvision (which timm, a TotalSegmentator dependency, needs) must come from the same index.
RUN pip install torch torchvision --index-url "${TORCH_INDEX}" \
    && pip install "TotalSegmentator==${TOTALSEGMENTATOR}"

COPY sdk/python-processor /opt/yggdrasil-processor
RUN pip install "/opt/yggdrasil-processor[volumes]"

# Weights, and a configuration that sends no usage statistics; TotalSegmentator rewrites the
# configuration's prediction counter on each run, so that file stays writable.
RUN python -c "from totalsegmentator.config import setup_totalseg, set_config_key; setup_totalseg(); set_config_key('send_usage_stats', False)" \
    && for task in ${TASKS}; do totalseg_download_weights -t "$task"; done \
    && chmod -R a+rX "${TOTALSEG_HOME_DIR}" && chmod a+w "${TOTALSEG_HOME_DIR}/config.json"

COPY sdk/python-processor/examples/totalsegmentator/ /app/
RUN mkdir -p /state /work /secrets && chmod 1777 /state /work

WORKDIR /app
ENV YGG_PROCESSOR_FUNCTION=totalseg_processor:process \
    YGG_PROCESSOR_DESCRIPTOR=/app/descriptor.json \
    YGG_PROCESSOR_KEYS=/secrets/processor-keys.json \
    YGG_PROCESSOR_STATE=/state/trust.json \
    YGG_PROCESSOR_WORK_DIR=/work \
    # Matplotlib (imported by TotalSegmentator's dependencies) needs a writable config directory;
    # user 10001 has no home, so it warned and made a temporary one on every start (WP-65, WP-107).
    MPLCONFIGDIR=/tmp/matplotlib
VOLUME ["/state"]
USER 10001
ENTRYPOINT ["ygg-processor", "run"]
