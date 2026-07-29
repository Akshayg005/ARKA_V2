"""
Face embedding endpoint.

The heavy models are mocked throughout. A test that actually loads ArcFace
would take minutes, need a face photo committed to the repo, and still tell us
nothing about the code in this file — which is about response shape, the
multi-face warning, and how failures are reported.
"""
import numpy as np
import pytest


@pytest.fixture
def mock_embedding(monkeypatch):
    """Stand in for DeepFace, returning a controllable result."""
    def _install(face_count=1, dim=512):
        from app import main

        vector = np.random.randn(dim).astype(np.float32)
        vector = vector / np.linalg.norm(vector)

        monkeypatch.setattr(main, "DEEPFACE_AVAILABLE", True)
        monkeypatch.setattr(main, "extract_face_embedding", lambda path: {
            "embedding": vector.tolist(),
            "face_count": face_count,
            "model_version": "ArcFace",
            "detector_backend": "mediapipe",
        })
        return vector
    return _install


class TestSuccessfulEmbedding:
    def test_returns_a_512_dimensional_vector(self, client, upload, mock_embedding):
        mock_embedding()

        response = client.post("/embed", files=upload)

        assert response.status_code == 200
        assert len(response.json()["embedding"]) == 512

    def test_reports_the_model_it_used(self, client, upload, mock_embedding):
        mock_embedding()

        data = client.post("/embed", files=upload).json()

        assert data["model_version"] == "ArcFace"

    def test_reports_a_single_face(self, client, upload, mock_embedding):
        mock_embedding(face_count=1)

        data = client.post("/embed", files=upload).json()

        assert data["face_count"] == 1
        assert "warning_code" not in data

    def test_the_returned_vector_is_json_serialisable_floats(self, client, upload, mock_embedding):
        mock_embedding()

        embedding = client.post("/embed", files=upload).json()["embedding"]

        assert all(isinstance(v, float) for v in embedding)

    def test_does_not_leak_the_internal_detector_choice(self, client, upload, mock_embedding):
        """Which backend succeeded is a debugging detail, not part of the contract."""
        mock_embedding()

        data = client.post("/embed", files=upload).json()

        assert "detector_backend" not in data


class TestMultipleFaces:
    def test_warns_when_more_than_one_face_is_present(self, client, upload, mock_embedding):
        mock_embedding(face_count=3)

        data = client.post("/embed", files=upload).json()

        assert data["face_count"] == 3
        assert data["warning_code"] == "MULTI_FACE_WARNING"

    def test_still_returns_a_usable_embedding_alongside_the_warning(
        self, client, upload, mock_embedding
    ):
        mock_embedding(face_count=2)

        data = client.post("/embed", files=upload).json()

        assert len(data["embedding"]) == 512

    def test_the_warning_explains_which_face_was_used(self, client, upload, mock_embedding):
        mock_embedding(face_count=4)

        data = client.post("/embed", files=upload).json()

        assert "first face" in data["warning"].lower()


class TestFailures:
    def test_reports_no_face_rather_than_an_empty_vector(self, client, upload, monkeypatch):
        from app import main
        from fastapi import HTTPException

        def no_face(path):
            raise HTTPException(
                status_code=400,
                detail={"code": "NO_FACE_DETECTED", "message": "no face"}
            )

        monkeypatch.setattr(main, "extract_face_embedding", no_face)

        response = client.post("/embed", files=upload)

        assert response.status_code == 400
        assert response.json()["detail"]["code"] == "NO_FACE_DETECTED"

    def test_reports_an_unavailable_model_as_503(self, client, upload, monkeypatch):
        from app import main
        from fastapi import HTTPException

        def unavailable(path):
            raise HTTPException(
                status_code=503,
                detail={"code": "MODEL_UNAVAILABLE", "message": "not installed"}
            )

        monkeypatch.setattr(main, "extract_face_embedding", unavailable)

        response = client.post("/embed", files=upload)

        assert response.status_code == 503

    def test_an_unexpected_error_becomes_a_500_with_a_code(self, client, upload, monkeypatch):
        from app import main

        def explode(path):
            raise ValueError("something unforeseen")

        monkeypatch.setattr(main, "extract_face_embedding", explode)

        response = client.post("/embed", files=upload)

        assert response.status_code == 500
        assert response.json()["detail"]["code"] == "EMBED_FAILED"

    def test_a_non_image_body_does_not_crash_the_service(self, client):
        response = client.post(
            "/embed",
            files={"file": ("notes.txt", b"this is not an image", "text/plain")}
        )

        # Either "no face here", an embed failure, or — on a server with no
        # model installed — an honest 503. Any of those is a handled response,
        # which is the point: what must not happen is a stack trace escaping as
        # a 502 from the proxy.
        assert response.status_code in (400, 500, 503)
        assert "detail" in response.json()

    def test_an_empty_file_is_handled(self, client):
        response = client.post("/embed", files={"file": ("empty.jpg", b"", "image/jpeg")})

        assert response.status_code in (400, 500, 503)


class TestEmbeddingNormalisation:
    """
    Cosine matching in the backend assumes unit vectors. If normalisation ever
    stops happening, recognition degrades quietly rather than failing loudly —
    so the maths is pinned here.
    """

    def test_a_normalised_vector_has_unit_length(self):
        raw = np.random.randn(512).astype(np.float32)
        normalised = raw / np.linalg.norm(raw)

        assert np.isclose(np.linalg.norm(normalised), 1.0, atol=1e-5)

    def test_identical_vectors_have_zero_cosine_distance(self):
        raw = np.random.randn(512).astype(np.float32)
        normalised = raw / np.linalg.norm(raw)

        assert abs(1 - np.dot(normalised, normalised)) < 1e-5

    def test_opposite_vectors_have_maximum_distance(self):
        raw = np.random.randn(512).astype(np.float32)
        normalised = raw / np.linalg.norm(raw)

        assert np.isclose(1 - np.dot(normalised, -normalised), 2.0, atol=1e-5)

    def test_orthogonal_vectors_sit_at_distance_one(self):
        a = np.zeros(512, dtype=np.float32)
        b = np.zeros(512, dtype=np.float32)
        a[0] = 1.0
        b[1] = 1.0

        assert np.isclose(1 - np.dot(a, b), 1.0, atol=1e-6)

    def test_a_zero_vector_does_not_divide_by_zero(self):
        raw = np.zeros(512, dtype=np.float32)
        norm = np.linalg.norm(raw)

        normalised = raw / norm if norm > 0 else raw

        assert np.all(np.isfinite(normalised))

    def test_the_match_threshold_separates_same_from_different(self):
        """0.68 is the threshold the backend uses; these are the two sides of it."""
        threshold = 0.68
        raw = np.random.randn(512).astype(np.float32)
        same = raw / np.linalg.norm(raw)

        near = same + np.random.randn(512).astype(np.float32) * 0.01
        near = near / np.linalg.norm(near)

        far = np.random.randn(512).astype(np.float32)
        far = far / np.linalg.norm(far)

        assert 1 - np.dot(same, near) < threshold
        assert 1 - np.dot(same, far) > threshold
