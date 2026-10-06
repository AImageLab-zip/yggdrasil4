"""Yggdrasil 4 API server."""

import os
from importlib.metadata import version

# Release images set YGG_VERSION (deploy/docker/api.Dockerfile); a checkout reports the package's.
__version__ = os.environ.get("YGG_VERSION") or version("ygg-api")
