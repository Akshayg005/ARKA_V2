"""
Upload handling: filename sanitising, path containment and size limits.

The uploaded filename is attacker-controlled and ends up in a path this service
writes to disk. safe_temp_name is the guard, so it is tested directly against
the shapes that would matter, and then again through the endpoint.
"""
import os

import pytest

from app.main import safe_temp_name, TEMP_DIR


class TestSafeTempName:
    @pytest.mark.parametrize("attack", [
        "../../app/main.py",
        "../../../etc/passwd",
        "..\\..\\windows\\system32\\config\\sam",
        "/etc/shadow",
        "C:\\Windows\\System32\\drivers\\etc\\hosts",
        "....//....//escape.jpg",
    ])
    def test_no_path_separators_survive(self, attack):
        result = safe_temp_name(attack)

        assert "/" not in result
        assert "\\" not in result
        assert not result.startswith(".")

    @pytest.mark.parametrize("attack", [
        "../../app/main.py",
        "/etc/shadow",
        "C:\\Windows\\evil.dll",
    ])
    def test_the_result_cannot_escape_the_temp_directory(self, attack):
        joined = os.path.abspath(os.path.join(TEMP_DIR, safe_temp_name(attack)))

        assert os.path.commonpath([joined, TEMP_DIR]) == TEMP_DIR

    def test_an_ordinary_name_is_left_readable(self):
        assert safe_temp_name("grandma-1998.jpg") == "grandma-1998.jpg"

    def test_a_missing_name_gets_a_default(self):
        assert safe_temp_name("") == "upload"
        assert safe_temp_name(None) == "upload"

    def test_a_name_of_only_unsafe_characters_still_yields_something(self):
        result = safe_temp_name("../../")

        assert result
        assert "/" not in result

    def test_a_long_name_is_truncated(self):
        result = safe_temp_name("a" * 500 + ".jpg")

        assert len(result) <= 100

    def test_a_leading_dot_is_stripped_so_no_hidden_file_is_written(self):
        assert not safe_temp_name(".bashrc").startswith(".")

    @pytest.mark.parametrize("name,expected_chars", [
        ("photo (1).jpg", set("photo_1.jpg_()")),
        ("café.jpg", None),
        ("日本語.jpg", None),
        ("photo\x00.jpg", None),
        ("photo\r\n.jpg", None),
    ])
    def test_only_safe_characters_remain(self, name, expected_chars):
        result = safe_temp_name(name)

        assert all(c.isalnum() or c in "._-" for c in result)

    def test_a_non_ascii_name_does_not_reduce_to_nothing(self):
        """
        OpenCV cannot read non-ASCII paths, so those characters are replaced
        rather than kept. The result must still be a usable filename.
        """
        result = safe_temp_name("日本語.jpg")

        assert result
        assert result.isascii()


class TestUploadLimits:
    def test_rejects_a_body_over_the_configured_limit(self, client):
        # The conftest pins MAX_UPLOAD_BYTES to 1MB.
        oversized = b"\xff" * (1024 * 1024 + 1)

        response = client.post(
            "/embed",
            files={"file": ("big.jpg", oversized, "image/jpeg")}
        )

        assert response.status_code == 413
        assert response.json()["detail"]["code"] == "FILE_TOO_LARGE"

    def test_accepts_a_body_just_under_the_limit(self, client):
        just_under = b"\xff" * (1024 * 1024 - 100)

        response = client.post(
            "/embed",
            files={"file": ("ok.jpg", just_under, "image/jpeg")}
        )

        # Not a valid image, so it will fail to produce an embedding — but it
        # must fail on the image, not on the size.
        assert response.status_code != 413

    @pytest.mark.parametrize("endpoint", ["/embed", "/detect-objects"])
    def test_a_missing_file_is_a_validation_error(self, client, endpoint):
        response = client.post(endpoint)

        assert response.status_code == 422


class TestTempFileHygiene:
    def _temp_files(self):
        if not os.path.isdir(TEMP_DIR):
            return set()
        return set(os.listdir(TEMP_DIR))

    def test_a_successful_request_leaves_no_file_behind(self, client, upload, monkeypatch):
        from app import main

        monkeypatch.setattr(main, "extract_face_embedding", lambda path: {
            "embedding": [0.0] * 512,
            "face_count": 1,
            "model_version": "ArcFace",
            "detector_backend": "skip",
        })

        before = self._temp_files()
        client.post("/embed", files=upload)

        assert self._temp_files() == before

    def test_a_failed_request_also_leaves_no_file_behind(self, client, upload, monkeypatch):
        """The cleanup lives in a finally block — this is what proves it."""
        from app import main

        def explode(path):
            raise RuntimeError("model exploded")

        monkeypatch.setattr(main, "extract_face_embedding", explode)

        before = self._temp_files()
        response = client.post("/embed", files=upload)

        assert response.status_code == 500
        assert self._temp_files() == before

    def test_an_oversized_upload_is_rejected_before_anything_is_written(self, client):
        before = self._temp_files()

        client.post(
            "/embed",
            files={"file": ("big.jpg", b"\xff" * (1024 * 1024 + 1), "image/jpeg")}
        )

        assert self._temp_files() == before
