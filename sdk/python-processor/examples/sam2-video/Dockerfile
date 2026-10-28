# syntax=docker/dockerfile:1
#
# SAM 2.1 video propagation as a Yggdrasil processor, with the model's weights in the image (no
# download at run time). Build from the repository root:
#
#   docker build -f sdk/python-processor/examples/sam2-video/Dockerfile -t ygg-sam2-video .
#
# CPU-only PyTorch by default. For a GPU image pass a CUDA wheel index, for example
# `--build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu126`, and run with `--gpus all`.
# `--build-arg MODEL=small` (or `base_plus`, `large`) takes a larger SAM 2.1 model; pass its
# checkpoint's SHA-256 as CHECKPOINT_SHA256 (the default checks the tiny one's). README.md has
# the manual test.

FROM python:3.12-slim

ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
# facebookresearch/sam2 at a fixed commit (main, 16 December 2024); no CUDA extension is built.
ARG SAM2_COMMIT=2b90b9f5ceec907a1c18123530e92e794ad901a4
ARG MODEL=tiny
ARG CHECKPOINT_SHA256=7402e0d864fa82708a20fbd15bc84245c2f26dff0eb43a4b5b93452deb34be69
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    SAM2_BUILD_CUDA=0

# SAM 2 builds against the PyTorch installed first (no isolated build, which would fetch
# another, CUDA PyTorch).
RUN pip install torch torchvision --index-url "${TORCH_INDEX}" \
    && pip install setuptools wheel "av==19.0.1" "pillow==12.3.0" \
    && pip install --no-build-isolation \
        "https://github.com/facebookresearch/sam2/archive/${SAM2_COMMIT}.tar.gz"

COPY sdk/python-processor /opt/yggdrasil-processor
RUN pip install /opt/yggdrasil-processor

# The checkpoint, checked against its SHA-256, and the model's configuration name.
RUN case "${MODEL}" in \
        tiny) config=t ;; small) config=s ;; base_plus) config=b+ ;; large) config=l ;; \
        *) echo "MODEL is tiny, small, base_plus or large" >&2; exit 1 ;; \
    esac \
    && mkdir -p /opt/sam2 \
    && python -c "import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])" \
        "https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_${MODEL}.pt" \
        /opt/sam2/checkpoint.pt \
    && echo "${CHECKPOINT_SHA256}  /opt/sam2/checkpoint.pt" | sha256sum -c - \
    && echo "configs/sam2.1/sam2.1_hiera_${config}.yaml" > /opt/sam2/config \
    && chmod -R a+rX /opt/sam2

COPY sdk/python-processor/examples/sam2-video/ /app/
RUN mkdir -p /state /work /secrets && chmod 1777 /state /work

WORKDIR /app
ENV YGG_PROCESSOR_FUNCTION=sam2_video:process \
    YGG_PROCESSOR_DESCRIPTOR=/app/descriptor.json \
    YGG_PROCESSOR_KEYS=/secrets/processor-keys.json \
    YGG_PROCESSOR_STATE=/state/trust.json \
    YGG_PROCESSOR_WORK_DIR=/work \
    SAM2_CHECKPOINT=/opt/sam2/checkpoint.pt \
    SAM2_CONFIG_FILE=/opt/sam2/config
VOLUME ["/state"]
USER 10001
ENTRYPOINT ["ygg-processor", "run"]
