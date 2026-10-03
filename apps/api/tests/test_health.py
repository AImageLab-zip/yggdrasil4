from fastapi.testclient import TestClient

from ygg_api import __version__
from ygg_api.app import create_app


def test_health_reports_ok_and_version() -> None:
    response = TestClient(create_app()).get("/v1/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": __version__}
