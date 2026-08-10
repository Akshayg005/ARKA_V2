"""
ARKA ML Service — Pure Inference Engine
Provides face embedding extraction and object detection.
No database access — the Express backend handles all persistence.
"""

import os
import re
import secrets
import uuid
import tempfile
import time
from contextlib import asynccontextmanager

os.environ["TF_ENABLE_ONEDNN_OPTS"] = "0"
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "2"

from dotenv import load_dotenv
load_dotenv()

import numpy as np
from fastapi import FastAPI, File, UploadFile, HTTPException, Depends, Header
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware

# DeepFace for face embeddings
try:
    from deepface import DeepFace
    DEEPFACE_AVAILABLE = True
except ImportError:
    print("WARNING: DeepFace not found. Install with: pip install deepface")
    DeepFace = None
    DEEPFACE_AVAILABLE = False

# YOLOv8 for object detection
try:
    from ultralytics import YOLO
    YOLO_MODEL = None  # Loaded at startup
    YOLO_AVAILABLE = True
except ImportError:
    print("WARNING: YOLOv8 not available. Install with: pip install ultralytics")
    YOLO_MODEL = None
    YOLO_AVAILABLE = False

# Configuration
MODEL_NAME = os.getenv("MODEL_NAME", "ArcFace")
EMBEDDING_DIM = 512  # ArcFace produces 512-dim embeddings
ALLOWED_ORIGINS = os.getenv("ALLOWED_ORIGINS", "http://localhost:3001").split(",")

# Shared secret with the Express backend. This service has no user auth of its
# own and binds 0.0.0.0, so without it anything that can reach the port can run
# inference for free. Set the same value as ML_SERVICE_TOKEN on the backend.
SERVICE_TOKEN = os.getenv("ML_SERVICE_TOKEN", "")

# Refuse oversized bodies before they reach disk or a model.
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_BYTES", 10 * 1024 * 1024))

# Temp directory for uploaded files.
#
# Deliberately not "./temp_uploads". OpenCV, which DeepFace reads images
# through, cannot open a path containing non-ASCII characters — it fails with
# "Input image must not have non-english characters" and every request looks
# like a face that could not be detected. A checkout living under an accented,
# CJK or otherwise non-ASCII directory name would therefore break face
# recognition entirely, with an error message pointing at the photo rather than
# at the path.
#
# So the working directory is only used when it is safe to do so; otherwise the
# system temp directory is used instead. ML_TEMP_DIR overrides both.
def _resolve_temp_dir() -> str:
    configured = os.getenv("ML_TEMP_DIR")
    if configured:
        return os.path.abspath(configured)

    local = os.path.abspath("temp_uploads")
    if local.isascii():
        return local

    fallback = os.path.join(tempfile.gettempdir(), "arka-ml-uploads")
    print(
        f"! Working directory contains non-ASCII characters, which OpenCV cannot read.\n"
        f"  Falling back to {fallback} for uploads. Set ML_TEMP_DIR to override."
    )
    return os.path.abspath(fallback)


TEMP_DIR = _resolve_temp_dir()
os.makedirs(TEMP_DIR, exist_ok=True)

if not TEMP_DIR.isascii():
    print(
        "! WARNING: the temp directory still contains non-ASCII characters. "
        "Face embedding will fail — set ML_TEMP_DIR to an ASCII-only path."
    )

# Track startup time for health checks
START_TIME = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Warm-start models at startup to avoid cold-start latency."""
    global YOLO_MODEL, START_TIME
    START_TIME = time.time()

    # Load YOLOv8 model
    if YOLO_AVAILABLE:
        try:
            model_path = os.getenv("YOLO_MODEL_PATH", "yolov8n.pt")
            YOLO_MODEL = YOLO(model_path)
            print(f"✓ YOLOv8 loaded: {model_path}")
        except Exception as e:
            print(f"✗ YOLOv8 load failed: {e}")
            YOLO_MODEL = None

    # Warm-start DeepFace by running a dummy inference
    if DEEPFACE_AVAILABLE:
        try:
            # Create a tiny dummy image to trigger model download/loading
            dummy_path = os.path.join(TEMP_DIR, "_warmup.jpg")
            try:
                from PIL import Image
                img = Image.new("RGB", (160, 160), color=(128, 128, 128))
                img.save(dummy_path)
                DeepFace.represent(
                    img_path=dummy_path,
                    model_name=MODEL_NAME,
                    detector_backend="skip",
                    enforce_detection=False
                )
                print(f"✓ DeepFace warm-started with {MODEL_NAME}")
            finally:
                if os.path.exists(dummy_path):
                    os.remove(dummy_path)
        except Exception as e:
            print(f"✗ DeepFace warm-start failed (model will load on first request): {e}")

    if not SERVICE_TOKEN:
        print("WARNING: ML_SERVICE_TOKEN is not set — this service will accept "
              "inference requests from anyone who can reach the port. Set it here "
              "and on the backend before exposing this beyond localhost.")

    print(f"ML Service ready — model={MODEL_NAME}, embedding_dim={EMBEDDING_DIM}")
    yield
    print("ML Service shutting down")


app = FastAPI(
    title="ARKA ML Service",
    description="Pure inference engine for face embeddings and object detection",
    version="2.0.0",
    lifespan=lifespan
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["POST", "GET"],
    allow_headers=["*"],
)


# ============================================================
# Helper functions
# ============================================================

def require_service_token(x_ml_service_token: str = Header(default="")):
    """Reject calls that do not carry the backend's shared secret."""
    if not SERVICE_TOKEN:
        return  # Not configured (local dev) — allow, but the startup log warns.

    if not secrets.compare_digest(x_ml_service_token, SERVICE_TOKEN):
        raise HTTPException(
            status_code=401,
            detail={"code": "UNAUTHORIZED", "message": "Invalid service token"}
        )


def safe_temp_name(filename: str) -> str:
    """
    Build a filename that cannot escape TEMP_DIR.

    The uploaded name is attacker-controlled: something like '../../app/main.py'
    would otherwise make os.path.join write outside the temp directory. Only the
    basename is kept, and then only characters that cannot form a path.
    """
    base = os.path.basename(filename or "upload")
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base).lstrip(".")[:100]
    return cleaned or "upload"


async def save_temp_file(file: UploadFile) -> str:
    """Save uploaded file to temp directory, return path."""
    temp_filename = f"{uuid.uuid4()}_{safe_temp_name(file.filename)}"
    temp_path = os.path.join(TEMP_DIR, temp_filename)

    content = await file.read()

    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail={
                "code": "FILE_TOO_LARGE",
                "message": f"File exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)}MB limit"
            }
        )

    # Defence in depth: confirm the resolved path really is inside TEMP_DIR.
    resolved = os.path.abspath(temp_path)
    if os.path.commonpath([resolved, TEMP_DIR]) != TEMP_DIR:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_FILENAME", "message": "Invalid file name"}
        )

    with open(resolved, "wb") as f:
        f.write(content)

    return resolved


def cleanup_temp_file(path: str):
    """Remove temp file, log but don't raise on failure."""
    try:
        if path and os.path.exists(path):
            os.remove(path)
    except Exception as e:
        print(f"Warning: Could not delete temp file {path}: {e}")


def extract_face_embedding(img_path: str) -> dict:
    """
    Extract face embedding from image using DeepFace.
    Returns dict with: embedding, face_count, model_version
    Raises HTTPException on failure.
    """
    if not DEEPFACE_AVAILABLE:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "MODEL_UNAVAILABLE",
                "message": "DeepFace is not installed on this server"
            }
        )

    # Try multiple detector backends in order of preference.
    #
    # Which backends work depends on the installed packages:
    #   - mediapipe: requires `pip install mediapipe`
    #   - opencv:    requires haarcascade XML + dnn module (opencv-contrib)
    #   - retinaface: ships its own weights — reliably available
    #
    # The previous fallback chain ended with ("skip", False), which did no
    # detection at all — it embedded raw pixels of whatever image was given.
    # That always succeeded, producing false 99% matches for blank walls,
    # fingers over the lens, etc. That fallback is gone.
    #
    # Now only real detectors are used. If none finds a face the endpoint
    # returns NO_FACE_DETECTED and the backend shows a patient-friendly
    # message. RetinaFace is the anchor — it works on every machine.
    #
    # A face_confidence safety net rejects detections below 0.50: if a
    # backend claims to find a face but is barely sure, the crop is
    # unreliable and the embedding would be poor.
    MIN_FACE_CONFIDENCE = 0.50

    backends = [
        ("retinaface", True),
        ("mediapipe", True),
        ("opencv", True),
    ]

    last_error = None
    for backend, enforce in backends:
        try:
            embedding_objs = DeepFace.represent(
                img_path=img_path,
                model_name=MODEL_NAME,
                detector_backend=backend,
                enforce_detection=enforce
            )

            if embedding_objs and len(embedding_objs) > 0:
                best = embedding_objs[0]
                embedding = best["embedding"]

                # Safety net: reject low-confidence detections. A backend
                # that "finds" a face at 10% confidence is guessing, and
                # the resulting crop will produce a poor embedding.
                face_conf = best.get("face_confidence", 1.0)
                if face_conf < MIN_FACE_CONFIDENCE:
                    last_error = (
                        f"{backend} detected a region (confidence={face_conf:.2f}) "
                        f"below the {MIN_FACE_CONFIDENCE} threshold"
                    )
                    continue

                # Normalize embedding to unit vector for cosine similarity
                embedding_np = np.array(embedding, dtype=np.float32)
                norm = np.linalg.norm(embedding_np)
                if norm > 0:
                    embedding_np = embedding_np / norm

                return {
                    "embedding": embedding_np.tolist(),
                    "face_count": len(embedding_objs),
                    "model_version": MODEL_NAME,
                    "detector_backend": backend
                }
        except Exception as e:
            last_error = str(e)
            continue

    # All backends failed — no face detected
    raise HTTPException(
        status_code=400,
        detail={
            "code": "NO_FACE_DETECTED",
            "message": "Could not detect a face in the image. Ensure the image contains a clear, well-lit face.",
            "debug": last_error
        }
    )


# ============================================================
# Endpoints
# ============================================================

@app.get("/health")
async def health_check():
    """Health check with model status and uptime."""
    uptime = round(time.time() - START_TIME, 1) if START_TIME else 0
    return {
        "status": "healthy",
        "model": MODEL_NAME,
        "embedding_dim": EMBEDDING_DIM,
        "deepface_available": DEEPFACE_AVAILABLE,
        "yolo_available": YOLO_MODEL is not None,
        "uptime_seconds": uptime
    }


@app.post("/embed")
async def embed_face(
    file: UploadFile = File(...),
    _auth: None = Depends(require_service_token)
):
    """
    Extract face embedding from an uploaded image.
    
    Returns:
        - embedding: list of floats (512-dim normalized vector)
        - face_count: number of faces detected (processes first face only)
        - model_version: the DeepFace model used
    
    Error codes:
        - NO_FACE_DETECTED (400): No face found in the image. Only real
          detectors are used — the endpoint will not silently embed raw
          pixels when no face is present.
        - MULTI_FACE_WARNING: Multiple faces detected — first face used (returned in response, not an error)
        - MODEL_UNAVAILABLE (503): DeepFace not installed
    """
    temp_path = None
    try:
        temp_path = await save_temp_file(file)
        result = extract_face_embedding(temp_path)

        response = {
            "embedding": result["embedding"],
            "face_count": result["face_count"],
            "model_version": result["model_version"]
        }

        # Add warning if multiple faces detected
        if result["face_count"] > 1:
            response["warning"] = f"Multiple faces detected ({result['face_count']}). Using the first face only."
            response["warning_code"] = "MULTI_FACE_WARNING"

        return JSONResponse(content=response)

    except HTTPException:
        raise
    except Exception as e:
        print(f"Embed error: {e}")
        raise HTTPException(
            status_code=500,
            detail={
                "code": "EMBED_FAILED",
                "message": f"Face embedding extraction failed: {str(e)}"
            }
        )
    finally:
        cleanup_temp_file(temp_path)


def _is_no_face_error(error: Exception) -> bool:
    """
    Did the detector run and find nothing, or could it not run at all?

    The distinction decides whether a user is told to retake their photo. Get it
    wrong and someone with a perfectly good picture is sent round a loop they
    cannot escape, because the real problem is on the server.

    DeepFace signals a genuine miss with FaceNotDetected (or a ValueError whose
    message says so). Everything else — ImportError for an optional package, a
    ValueError complaining that a cascade file or the dnn module is absent —
    means that backend never looked at the image.
    """
    if type(error).__name__ == "FaceNotDetected":
        return True

    message = str(error).lower()
    if "could not be detected" in message or "face could not be" in message:
        return True

    # Phrases DeepFace uses when a backend itself is missing. Checked
    # explicitly so a future message change fails closed — treated as
    # "unavailable" rather than silently becoming "no face".
    unavailable_markers = (
        "ensure the library is installed",
        "confirm that opencv is installed",
        "optional dependency",
        "optional detector",
        "you can install it",
    )
    if any(marker in message for marker in unavailable_markers):
        return False

    return False


@app.post("/detect-face")
async def detect_face(
    file: UploadFile = File(...),
    _auth: None = Depends(require_service_token)
):
    """
    Is there a face in this image?

    Deliberately separate from /embed. That endpoint answers "give me an
    embedding" and falls back, as a last resort, to detector_backend="skip"
    with enforce_detection=False — which does no detection at all and simply
    embeds whatever pixels it was handed. That is the right behaviour for
    recognition, where refusing to answer is worse than answering tentatively.

    It is the wrong behaviour for a signup gate. Because the fallback always
    succeeds, /embed could never report NO_FACE_DETECTED, so the profile photo
    check accepted any image at all — a screenshot, a blank wall, a picture of a
    cat. This endpoint only ever uses real detectors, and reports honestly when
    none of them find a face.

    Returns:
        - face_detected: bool
        - face_count: how many faces were found
        - detector: which backend found them
    """
    temp_path = None
    try:
        # The upload is validated before the server's own capability is
        # considered, because the two answer different questions. An oversized
        # or unreadable file is the caller's problem and stays their problem
        # whether or not a detector is installed — answering 503 to a 20MB
        # upload tells them to retry later, when what they actually need to
        # hear is that the file is too big.
        temp_path = await save_temp_file(file)

        if not DEEPFACE_AVAILABLE:
            raise HTTPException(
                status_code=503,
                detail={
                    "code": "MODEL_UNAVAILABLE",
                    "message": "Face detection is not installed on this server"
                }
            )

        # Real detectors only. No "skip", and enforce_detection stays on, so a
        # negative result means the detector genuinely found nothing.
        #
        # Ordered by reliability: retinaface ships its own weights and works
        # on every machine. The others are kept as fallbacks in case they
        # are installed and happen to be faster.
        tried = []
        reached_a_verdict = False
        unreadable = False

        for backend in ("retinaface", "mediapipe", "opencv", "ssd"):
            try:
                faces = DeepFace.extract_faces(
                    img_path=temp_path,
                    detector_backend=backend,
                    enforce_detection=True,
                    align=False
                )
                reached_a_verdict = True
                if faces:
                    return JSONResponse(content={
                        "face_detected": True,
                        "face_count": len(faces),
                        "detector": backend
                    })
            except Exception as e:
                tried.append(f"{backend}: {type(e).__name__}")
                if "exception while loading" in str(e).lower():
                    # The file is not a decodable image. That is the caller's
                    # problem, not a missing detector, and trying three more
                    # backends will reach the same conclusion more slowly.
                    unreadable = True
                    break
                if _is_no_face_error(e):
                    # The detector ran and found nothing. That is an answer.
                    reached_a_verdict = True
                # Anything else means this backend could not run at all —
                # missing package, missing weights, no dnn module. Not an
                # answer; try the next one.
                continue

        if unreadable:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "INVALID_IMAGE",
                    "message": "That file could not be read as an image."
                }
            )

        if not reached_a_verdict:
            # Every backend failed to *run*. Reporting "no face" here is what
            # made signup impossible on a machine with no working detector:
            # the honest answer is that we could not look, and the caller
            # decides whether to accept the photo unverified.
            print(f"Face detection unavailable — no usable backend. Tried: {tried}")
            raise HTTPException(
                status_code=503,
                detail={
                    "code": "DETECTOR_UNAVAILABLE",
                    "message": "No face detector is available on this server",
                    "tried": tried
                }
            )

        return JSONResponse(content={
            "face_detected": False,
            "face_count": 0,
            "detector": None
        })

    except HTTPException:
        raise
    except Exception as e:
        print(f"Face detection error: {e}")
        raise HTTPException(
            status_code=500,
            detail={
                "code": "DETECTION_FAILED",
                "message": f"Face detection failed: {str(e)}"
            }
        )
    finally:
        cleanup_temp_file(temp_path)


@app.post("/detect-objects")
async def detect_objects(
    file: UploadFile = File(...),
    _auth: None = Depends(require_service_token)
):
    """
    Detect objects in image using YOLOv8.
    Returns raw detection results — backend enriches with custom descriptions.
    
    Returns:
        - objects: list of { label, confidence }
        - count: number of objects detected
    """
    if not YOLO_MODEL:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "MODEL_UNAVAILABLE",
                "message": "Object detection model not available"
            }
        )

    temp_path = None
    try:
        temp_path = await save_temp_file(file)

        results = YOLO_MODEL(temp_path, verbose=False)

        detected_objects = []
        seen_labels = set()

        for result in results:
            if result.boxes is not None:
                for box in result.boxes:
                    confidence = float(box.conf[0])
                    if confidence > 0.5:
                        class_id = int(box.cls[0])
                        label = result.names[class_id]
                        if label not in seen_labels:
                            seen_labels.add(label)
                            detected_objects.append({
                                "label": label,
                                "confidence": round(confidence, 3)
                            })

        # Sort by confidence descending, limit to top 5
        detected_objects.sort(key=lambda x: x["confidence"], reverse=True)
        detected_objects = detected_objects[:5]

        return JSONResponse(content={
            "objects": detected_objects,
            "count": len(detected_objects)
        })

    except HTTPException:
        raise
    except Exception as e:
        print(f"Object detection error: {e}")
        raise HTTPException(
            status_code=500,
            detail={
                "code": "DETECTION_FAILED",
                "message": f"Object detection failed: {str(e)}"
            }
        )
    finally:
        cleanup_temp_file(temp_path)


if __name__ == "__main__":
    import uvicorn
    # Passed as an object rather than an import string: "main:app" only resolves
    # when the process happens to be started from inside app/, which broke
    # `python app/main.py` from the service root. Reload needs an import string,
    # so use `uvicorn app.main:app --reload` when you want hot reloading.
    uvicorn.run(
        app,
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", 8000))
    )
