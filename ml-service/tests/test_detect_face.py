"""
Face *detection*, as distinct from face embedding.

These two endpoints answer different questions and must be allowed to disagree.
/embed exists to produce a vector and will, as a last resort, embed an image no
detector recognised — good for recognition, useless as a gate. /detect-face
only ever consults real detectors, so it can say no.

The regression this guards is concrete: the signup photo check called /embed,
which can never fail, so it accepted a photo of anything at all.
"""
from contextlib import contextmanager
from unittest.mock import patch

import pytest


@contextmanager
def mocked_deepface():
    """
    A stand-in detector, on a machine that may not have a real one.

    Patching `app.main.DeepFace` alone is not enough. The endpoint checks
    `DEEPFACE_AVAILABLE` first and answers 503 without ever touching DeepFace,
    so on any machine without the package — CI, most obviously — every test
    below was asserting against that 503 rather than the behaviour it names.
    They did not fail there; they passed for the wrong reason until the
    expected status happened not to be 503, which is a worse outcome than
    failing.

    Both are patched together so these tests exercise the detector-selection
    logic wherever they run. The tests that genuinely care about the package
    being absent set the flag themselves, and the ones that use real detectors
    do not come through here at all.
    """
    with patch("app.main.DeepFace") as deepface, \
         patch("app.main.DEEPFACE_AVAILABLE", True):
        yield deepface


class TestDetection:
    def test_reports_a_face_when_a_detector_finds_one(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.return_value = [{"face": "data"}]

            response = client.post("/detect-face", files=upload)

        assert response.status_code == 200
        assert response.json()["face_detected"] is True

    def test_counts_the_faces_it_found(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.return_value = [{"face": 1}, {"face": 2}]

            data = client.post("/detect-face", files=upload).json()

        assert data["face_count"] == 2

    def test_names_the_detector_that_succeeded(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.return_value = [{"face": "data"}]

            data = client.post("/detect-face", files=upload).json()

        assert data["detector"] == "retinaface"

    # The whole point of the endpoint: when nothing detects a face, say so.
    def test_reports_no_face_when_every_detector_fails(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = ValueError("Face could not be detected")

            data = client.post("/detect-face", files=upload).json()

        assert data["face_detected"] is False
        assert data["face_count"] == 0
        assert data["detector"] is None

    def test_falls_through_to_the_next_detector(self, client, upload):
        """retinaface may fail; mediapipe should still get a turn."""
        calls = []

        def flaky(img_path, detector_backend, enforce_detection, align):
            calls.append(detector_backend)
            if detector_backend == "retinaface":
                raise ImportError("retinaface not installed")
            return [{"face": "data"}]

        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = flaky

            data = client.post("/detect-face", files=upload).json()

        assert calls[0] == "retinaface"
        assert data["face_detected"] is True
        assert data["detector"] == "mediapipe"

    # enforce_detection=True and no "skip" backend are what make a negative
    # answer meaningful. If either changes, this endpoint silently becomes a
    # rubber stamp again.
    def test_never_disables_detection(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = ValueError("no face")

            client.post("/detect-face", files=upload)

        assert deepface.extract_faces.call_count > 0
        for call in deepface.extract_faces.call_args_list:
            assert call.kwargs["enforce_detection"] is True
            assert call.kwargs["detector_backend"] != "skip"


class TestUnavailableVersusNoFace:
    """
    The distinction that made signup impossible.

    On a machine without mediapipe, and with an opencv build missing its
    haarcascade XML and dnn module, three of the four backends raise on every
    image. Treating those as "no face" meant the picker rejected every photo
    ever taken, and refreshing did not help because nothing about it was
    stateful — it was simply always wrong.
    """

    def _error(self, name, message):
        err = type(name, (Exception,), {})(message)
        return err

    def test_a_missing_package_is_not_a_missing_face(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = ImportError(
                "MediaPipe is an optional detector, ensure the library is installed."
            )

            response = client.post("/detect-face", files=upload)

        # 503, not "no face". The caller can then accept the photo unverified
        # instead of blaming the user's picture.
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "DETECTOR_UNAVAILABLE"

    def test_a_missing_cascade_file_is_not_a_missing_face(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = ValueError(
                "Confirm that opencv is installed on your environment! Expected path ..."
            )

            response = client.post("/detect-face", files=upload)

        assert response.status_code == 503

    def test_a_missing_dnn_module_is_not_a_missing_face(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = ValueError(
                "Exception while calling opencv.dnn module. This is an optional dependency."
            )

            response = client.post("/detect-face", files=upload)

        assert response.status_code == 503

    def test_a_genuine_miss_is_reported_as_no_face(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = self._error(
                "FaceNotDetected",
                "Face could not be detected in image.jpg."
            )

            response = client.post("/detect-face", files=upload)

        assert response.status_code == 200
        assert response.json()["face_detected"] is False

    def test_one_working_backend_is_enough_for_a_verdict(self, client, upload):
        """Three broken detectors must not outvote the one that ran."""
        def by_backend(img_path, detector_backend, enforce_detection, align):
            if detector_backend == "retinaface":
                raise self._error("FaceNotDetected", "Face could not be detected")
            raise ImportError("optional detector")

        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = by_backend

            response = client.post("/detect-face", files=upload)

        assert response.status_code == 200
        assert response.json()["face_detected"] is False

    def test_retinaface_is_among_the_backends_tried(self, client, upload):
        """It is the only one that works on a stock install here."""
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = ImportError("nope")

            client.post("/detect-face", files=upload)

        attempted = [
            call.kwargs["detector_backend"]
            for call in deepface.extract_faces.call_args_list
        ]
        assert "retinaface" in attempted

    def test_an_unreadable_file_is_the_callers_fault(self, client, upload):
        with mocked_deepface() as deepface:
            deepface.extract_faces.side_effect = ValueError(
                "Exception while loading /tmp/whatever.jpg"
            )

            response = client.post("/detect-face", files=upload)

        assert response.status_code == 400
        assert response.json()["detail"]["code"] == "INVALID_IMAGE"


class TestAgainstRealDetectors:
    """
    Runs the actual detectors rather than a mock.

    A mocked test cannot catch the failure that shipped, because the failure was
    a wrong assumption about what the real library does on this machine.
    """

    def test_a_blank_image_is_reported_as_having_no_face(self, client, jpeg_bytes):
        response = client.post(
            "/detect-face",
            files={"file": ("blank.jpg", jpeg_bytes((300, 300)), "image/jpeg")}
        )

        # Either a working detector says "no face" (200) or none is installed
        # (503). What must never happen is a 500, or a claim that a grey square
        # contains a face.
        assert response.status_code in (200, 503)
        if response.status_code == 200:
            assert response.json()["face_detected"] is False

    def test_at_least_one_detector_works_in_this_environment(self, client, jpeg_bytes):
        """
        A deployment with no usable detector accepts every photo unverified.
        That is the safe fallback, not the intended state — this test says so
        out loud rather than letting it pass silently.
        """
        response = client.post(
            "/detect-face",
            files={"file": ("blank.jpg", jpeg_bytes((300, 300)), "image/jpeg")}
        )

        if response.status_code == 503:
            import pytest
            pytest.skip(
                "No face detector installed. Face checking is disabled and every "
                "photo will be accepted unverified. Install one with: "
                "pip install mediapipe"
            )

        assert response.status_code == 200


class TestFailures:
    def test_reports_503_when_deepface_is_missing(self, client, upload, monkeypatch):
        from app import main

        monkeypatch.setattr(main, "DEEPFACE_AVAILABLE", False)

        response = client.post("/detect-face", files=upload)

        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "MODEL_UNAVAILABLE"

    def test_a_missing_file_is_a_validation_error(self, client):
        assert client.post("/detect-face").status_code == 422

    def test_a_non_image_body_does_not_crash_the_service(self, client):
        response = client.post(
            "/detect-face",
            files={"file": ("notes.txt", b"not an image", "text/plain")}
        )

        # No detector is mocked here on purpose: this asks what a real
        # deployment does with rubbish input. 503 belongs in the list for the
        # same reason it does in TestAgainstRealDetectors — on a server with no
        # detector installed, "I cannot look at this" is the honest answer, and
        # the only outcome actually being ruled out is an unhandled crash.
        assert response.status_code in (200, 400, 500, 503)

    def test_rejects_an_oversized_upload(self, client):
        response = client.post(
            "/detect-face",
            files={"file": ("big.jpg", b"\xff" * (1024 * 1024 + 1), "image/jpeg")}
        )

        assert response.status_code == 413


class TestAuthentication:
    def test_requires_the_service_token(self, anon_client, upload):
        assert anon_client.post("/detect-face", files=upload).status_code == 401

    def test_rejects_a_wrong_token(self, anon_client, upload):
        response = anon_client.post(
            "/detect-face",
            files=upload,
            headers={"X-ML-Service-Token": "nope"}
        )

        assert response.status_code == 401


class TestTempFileHygiene:
    def test_leaves_no_file_behind(self, client, upload):
        import os
        from app.main import TEMP_DIR

        before = set(os.listdir(TEMP_DIR)) if os.path.isdir(TEMP_DIR) else set()

        with mocked_deepface() as deepface:
            deepface.extract_faces.return_value = [{"face": "data"}]
            client.post("/detect-face", files=upload)

        after = set(os.listdir(TEMP_DIR)) if os.path.isdir(TEMP_DIR) else set()
        assert after == before
