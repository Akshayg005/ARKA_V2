"""
Object detection endpoint.

The filtering the service does on top of YOLO is the part worth testing: a
confidence floor, de-duplication by label, and a cap of five results. A patient
being read a list of twelve half-guessed objects is worse than being read three
confident ones.
"""
from unittest.mock import MagicMock

import pytest


def fake_box(confidence, class_id):
    """A stand-in for one YOLO detection box."""
    box = MagicMock()
    box.conf = [confidence]
    box.cls = [class_id]
    return box


def fake_result(detections, names):
    """A stand-in for one YOLO result frame. `detections` is [(conf, class_id)]."""
    result = MagicMock()
    result.boxes = [fake_box(c, i) for c, i in detections]
    result.names = names
    return result


@pytest.fixture
def yolo(monkeypatch):
    """Install a fake YOLO model that returns the detections a test asks for."""
    def _install(detections, names):
        from app import main

        model = MagicMock(return_value=[fake_result(detections, names)])
        monkeypatch.setattr(main, "YOLO_MODEL", model)
        return model
    return _install


class TestDetection:
    def test_returns_a_detected_label_with_its_confidence(self, client, upload, yolo):
        yolo([(0.85, 0)], {0: "person"})

        data = client.post("/detect-objects", files=upload).json()

        assert data["count"] == 1
        assert data["objects"][0]["label"] == "person"
        assert data["objects"][0]["confidence"] == 0.85

    def test_rounds_confidence_to_three_places(self, client, upload, yolo):
        yolo([(0.856789, 0)], {0: "bottle"})

        data = client.post("/detect-objects", files=upload).json()

        assert data["objects"][0]["confidence"] == 0.857

    def test_returns_an_empty_list_when_nothing_is_found(self, client, upload, yolo):
        yolo([], {})

        data = client.post("/detect-objects", files=upload).json()

        assert data["objects"] == []
        assert data["count"] == 0


class TestConfidenceFiltering:
    def test_drops_a_detection_below_the_confidence_floor(self, client, upload, yolo):
        yolo([(0.30, 0)], {0: "person"})

        data = client.post("/detect-objects", files=upload).json()

        assert data["count"] == 0

    def test_drops_a_detection_exactly_at_the_floor(self, client, upload, yolo):
        """The check is strictly greater than 0.5, so 0.5 itself does not pass."""
        yolo([(0.5, 0)], {0: "person"})

        data = client.post("/detect-objects", files=upload).json()

        assert data["count"] == 0

    def test_keeps_a_detection_just_above_the_floor(self, client, upload, yolo):
        yolo([(0.51, 0)], {0: "person"})

        data = client.post("/detect-objects", files=upload).json()

        assert data["count"] == 1

    def test_keeps_only_the_confident_ones_from_a_mixed_frame(self, client, upload, yolo):
        yolo(
            [(0.9, 0), (0.2, 1), (0.7, 2), (0.1, 3)],
            {0: "person", 1: "kite", 2: "cup", 3: "boat"}
        )

        labels = [o["label"] for o in client.post("/detect-objects", files=upload).json()["objects"]]

        assert labels == ["person", "cup"]


class TestDeduplicationAndOrdering:
    def test_reports_a_repeated_label_once(self, client, upload, yolo):
        yolo([(0.9, 0), (0.8, 0), (0.7, 0)], {0: "person"})

        data = client.post("/detect-objects", files=upload).json()

        assert data["count"] == 1

    def test_orders_by_confidence_descending(self, client, upload, yolo):
        yolo(
            [(0.6, 0), (0.95, 1), (0.75, 2)],
            {0: "cup", 1: "person", 2: "bottle"}
        )

        labels = [o["label"] for o in client.post("/detect-objects", files=upload).json()["objects"]]

        assert labels == ["person", "bottle", "cup"]

    def test_caps_the_list_at_five(self, client, upload, yolo):
        names = {i: f"thing-{i}" for i in range(10)}
        yolo([(0.9 - i * 0.01, i) for i in range(10)], names)

        data = client.post("/detect-objects", files=upload).json()

        assert data["count"] == 5

    def test_the_five_it_keeps_are_the_most_confident(self, client, upload, yolo):
        names = {i: f"thing-{i}" for i in range(10)}
        # thing-0 is the most confident, thing-9 the least.
        yolo([(0.9 - i * 0.05, i) for i in range(10)], names)

        labels = [o["label"] for o in client.post("/detect-objects", files=upload).json()["objects"]]

        assert labels == ["thing-0", "thing-1", "thing-2", "thing-3", "thing-4"]


class TestFailures:
    def test_reports_503_when_the_model_is_not_loaded(self, client, upload, monkeypatch):
        from app import main

        monkeypatch.setattr(main, "YOLO_MODEL", None)

        response = client.post("/detect-objects", files=upload)

        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "MODEL_UNAVAILABLE"

    def test_an_inference_error_becomes_a_500_with_a_code(self, client, upload, monkeypatch):
        from app import main

        model = MagicMock(side_effect=RuntimeError("CUDA out of memory"))
        monkeypatch.setattr(main, "YOLO_MODEL", model)

        response = client.post("/detect-objects", files=upload)

        assert response.status_code == 500
        assert response.json()["detail"]["code"] == "DETECTION_FAILED"

    def test_a_frame_with_no_boxes_attribute_is_handled(self, client, upload, monkeypatch):
        from app import main

        result = MagicMock()
        result.boxes = None
        monkeypatch.setattr(main, "YOLO_MODEL", MagicMock(return_value=[result]))

        response = client.post("/detect-objects", files=upload)

        assert response.status_code == 200
        assert response.json()["count"] == 0
