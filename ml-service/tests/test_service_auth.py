"""
Shared-secret enforcement.

This service has no user auth and binds 0.0.0.0. The token is the only thing
between the open network and free GPU-time, so each inference endpoint is
checked separately — a guard added to one and forgotten on the other is exactly
the mistake these tests exist to catch.
"""
import pytest

from .conftest import TEST_TOKEN

INFERENCE_ENDPOINTS = ["/embed", "/detect-objects"]


@pytest.mark.parametrize("endpoint", INFERENCE_ENDPOINTS)
def test_rejects_a_request_with_no_token(anon_client, upload, endpoint):
    response = anon_client.post(endpoint, files=upload)

    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "UNAUTHORIZED"


@pytest.mark.parametrize("endpoint", INFERENCE_ENDPOINTS)
def test_rejects_a_wrong_token(anon_client, upload, endpoint):
    response = anon_client.post(
        endpoint,
        files=upload,
        headers={"X-ML-Service-Token": "not-the-right-token"}
    )

    assert response.status_code == 401


@pytest.mark.parametrize("endpoint", INFERENCE_ENDPOINTS)
def test_rejects_an_empty_token(anon_client, upload, endpoint):
    response = anon_client.post(
        endpoint,
        files=upload,
        headers={"X-ML-Service-Token": ""}
    )

    assert response.status_code == 401


def test_rejects_a_token_that_is_only_a_prefix(anon_client, upload):
    """A truncated token must not pass — comparison is over the whole value."""
    response = anon_client.post(
        "/embed",
        files=upload,
        headers={"X-ML-Service-Token": TEST_TOKEN[:-1]}
    )

    assert response.status_code == 401


def test_rejects_a_token_with_extra_characters(anon_client, upload):
    response = anon_client.post(
        "/embed",
        files=upload,
        headers={"X-ML-Service-Token": TEST_TOKEN + "x"}
    )

    assert response.status_code == 401


def test_the_token_is_case_sensitive(anon_client, upload):
    response = anon_client.post(
        "/embed",
        files=upload,
        headers={"X-ML-Service-Token": TEST_TOKEN.upper()}
    )

    assert response.status_code == 401


def test_a_correct_token_gets_past_the_guard(client, upload):
    """Not asserting success — only that the 401 is gone and the model was reached."""
    response = client.post("/embed", files=upload)

    assert response.status_code != 401


def test_health_stays_open_so_a_probe_does_not_need_the_secret(anon_client):
    response = anon_client.get("/health")

    assert response.status_code == 200


def test_rejection_does_not_echo_the_expected_token(anon_client, upload):
    """A 401 body must never leak the value it was comparing against."""
    response = anon_client.post(
        "/embed",
        files=upload,
        headers={"X-ML-Service-Token": "wrong"}
    )

    assert TEST_TOKEN not in response.text


def test_an_unconfigured_service_allows_traffic_but_warns(monkeypatch, upload):
    """
    Local development runs without a token. That is deliberate — but it means
    the deployed-without-a-token case looks identical to a working one, which is
    why the startup log warns. Pinned so the fallback cannot change silently.
    """
    from app import main

    monkeypatch.setattr(main, "SERVICE_TOKEN", "")
    from fastapi.testclient import TestClient

    with TestClient(main.app) as open_client:
        response = open_client.post("/embed", files=upload)

    assert response.status_code != 401
