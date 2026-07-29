"""
Health endpoint.

This is what a load balancer, the start script and the production monitor all
poll, so its shape is a contract rather than a convenience.
"""


def test_reports_healthy(anon_client):
    response = anon_client.get("/health")

    assert response.status_code == 200
    assert response.json()["status"] == "healthy"


def test_names_the_model_in_use(anon_client):
    data = anon_client.get("/health").json()

    assert data["model"] == "ArcFace"


def test_reports_the_embedding_width_the_backend_expects(anon_client):
    """The backend's pgvector column is fixed at 512 — a mismatch here breaks matching."""
    data = anon_client.get("/health").json()

    assert data["embedding_dim"] == 512


def test_reports_which_models_actually_loaded(anon_client):
    """
    A service that is up but has no models is not serving. Both flags are
    exposed so a monitor can tell "starting" from "broken".
    """
    data = anon_client.get("/health").json()

    assert "deepface_available" in data
    assert "yolo_available" in data
    assert isinstance(data["deepface_available"], bool)
    assert isinstance(data["yolo_available"], bool)


def test_reports_uptime(anon_client):
    data = anon_client.get("/health").json()

    assert "uptime_seconds" in data
    assert data["uptime_seconds"] >= 0


def test_needs_no_credentials(anon_client):
    """A probe should not have to hold the inference secret to check liveness."""
    assert anon_client.get("/health").status_code == 200


def test_leaks_no_configuration(anon_client):
    """Model status is fine to publish; paths and secrets are not."""
    body = anon_client.get("/health").text.lower()

    for leak in ("token", "secret", "password", "temp_dir", "c:\\\\", "/home/"):
        assert leak not in body
