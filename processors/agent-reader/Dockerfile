# The agent reader on a GPU machine. BASE is an image that already holds PyTorch (CUDA) and
# nnInteractive, e.g. the NNInteractive-Segmentation processor's image of yggdrasil4models.
ARG BASE
FROM ${BASE}

USER root
RUN apt-get update && apt-get install -y --no-install-recommends git nodejs npm \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code \
    && npm cache clean --force
COPY pyproject.toml NOTICE /opt/agent-reader/
COPY ygg_agent_reader /opt/agent-reader/ygg_agent_reader
RUN pip install --no-cache-dir /opt/agent-reader

# The agent CLI and nnInteractive's model cache write under HOME; mount /state to keep them.
ENV HOME=/state/home HF_HUB_OFFLINE=0
USER 10001
WORKDIR /state
ENTRYPOINT ["ygg-agent-reader"]
