"""
Shared fixtures for the ML service tests.

The service reads its whole configuration at import time, and `load_dotenv()`
picks up the developer's real .env. That is why the previous suite failed the
moment a token was configured locally: the tests sent no token and the service
correctly answered 401.

Setting the environment *here* fixes that for good. conftest is imported before
any test module, and `load_dotenv()` does not override variables that are
already set — so these values win regardless of what is in .env, and the suite
behaves the same on a laptop and in CI.
"""
import os
import tempfile

TEST_TOKEN = "test-service-token-not-a-real-secret"

os.environ["ML_SERVICE_TOKEN"] = TEST_TOKEN
os.environ["MODEL_NAME"] = "ArcFace"
os.environ["ALLOWED_ORIGINS"] = "http://localhost:3001"
os.environ["MAX_UPLOAD_BYTES"] = str(1024 * 1024)  # 1MB, so size tests stay fast
os.environ["TF_ENABLE_ONEDNN_OPTS"] = "0"
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "2"

# Uploads go to a throwaway directory rather than the working tree, so a test
# run cannot leave files behind in ml-service/temp_uploads.
os.environ["ML_TEMP_DIR"] = os.path.join(tempfile.gettempdir(), "arka-ml-tests")

import io  # noqa: E402
import pytest  # noqa: E402
from PIL import Image  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


@pytest.fixture(scope="session")
def app():
    """The FastAPI app, imported once the environment above is in place."""
    from app.main import app as fastapi_app
    return fastapi_app


@pytest.fixture
def client(app):
    """A client that carries the shared secret, like the Express backend does."""
    return TestClient(app, headers={"X-ML-Service-Token": TEST_TOKEN})


@pytest.fixture
def anon_client(app):
    """A client with no credentials — stands in for anything else on the network."""
    return TestClient(app)


@pytest.fixture
def jpeg_bytes():
    """A small, valid JPEG. Contains no face; tests that need one mock the model."""
    def _make(size=(160, 160), colour=(128, 128, 128)):
        buf = io.BytesIO()
        Image.new("RGB", size, color=colour).save(buf, format="JPEG")
        buf.seek(0)
        return buf
    return _make


@pytest.fixture
def upload(jpeg_bytes):
    """A ready-to-post multipart file tuple."""
    return {"file": ("test.jpg", jpeg_bytes(), "image/jpeg")}
