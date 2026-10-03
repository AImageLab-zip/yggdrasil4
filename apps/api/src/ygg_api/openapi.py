"""Write the OpenAPI document: ``python -m ygg_api.openapi <path>`` (run by ``make gen``)."""

import json
import sys
from pathlib import Path

from ygg_api.app import create_app
from ygg_api.settings import Settings


def main() -> None:
    # Placeholder credentials: building the document opens no connections.
    settings = Settings(
        s3_access_key_id="unused",
        s3_secret_access_key="unused",  # noqa: S106
        auth_pepper="unused-" * 6,
    )
    document = create_app(settings).openapi()
    Path(sys.argv[1]).write_text(json.dumps(document, indent=2, sort_keys=True) + "\n")


if __name__ == "__main__":
    main()
