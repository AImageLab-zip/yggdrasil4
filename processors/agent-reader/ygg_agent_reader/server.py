"""The MCP server the agent talks to: nninteractive-agent's, with the reader's tool set.

    ygg-agent-reader-mcp [--server URL | local] [--python off|full|guarded] [--workdir DIR]

YGG_AGENT_VIEWS3D=0 removes the 3D rendering tool.
"""

from __future__ import annotations

import os

from nninteractive_agent import mcp_server

from . import tools


def main(argv=None) -> None:
    tools.install(views3d=os.environ.get("YGG_AGENT_VIEWS3D", "1") != "0")
    mcp_server.main(argv)


if __name__ == "__main__":
    main()
