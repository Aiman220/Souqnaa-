"""
SOUQNAA — Recommendation Engine
FastAPI Microservice for Low-Latency Hybrid Machine Learning Inference

Production features:
- Constant-time X-Internal-Token authentication on inference/admin endpoints
- Fail-closed token requirement in production
- Safe unpickler mapping SouqnaHybridRecommender -> train_lightfm.SouqnaHybridRecommender
- Refuses to serve synthetic dev artifacts in production
- Optional non-blocking boot & periodic background retraining against PostgreSQL
  (so Render free/ephemeral disks stay fresh without needing a separate paid Cron/Disk)
"""

import hashlib
import hmac
import json
import os
import pickle
import re
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from contextlib import asynccontextmanager
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
ML_ROOT_DIR = os.path.abspath(os.path.join(CURRENT_DIR, '..'))
TRAINING_DIR = os.path.abspath(os.path.join(CURRENT_DIR, '../training'))
MODELS_DIR = os.path.abspath(os.path.join(CURRENT_DIR, '../models'))

# Load local .env files if present without overriding platform-injected env vars (e.g. Render)
load_dotenv(os.path.join(ML_ROOT_DIR, '.env'), override=False)
load_dotenv(os.path.join(ML_ROOT_DIR, '../.env'), override=False)
if TRAINING_DIR not in sys.path:
    sys.path.insert(0, TRAINING_DIR)

import train_lightfm  # noqa: F401,E402
from promotion_gate import is_valid_model_version, validate_model_eligibility  # noqa: E402

from schemas import (  # noqa: E402
    UserRecommendationRequest,
    UserRecommendationResponse,
    TrainingTriggerRequest,
    TrainingTriggerResponse,
    ProductScore,
)

ALLOWED_TRAINING_SCRIPTS = {
    "build_dataset.py",
    "build_features.py",
    "train_lightfm.py",
    "train_collaborative.py",
    "train_similarity.py",
    "evaluate.py",
    "export_model.py",
    "train_and_promote.py",
}

VERSION_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

model_instance = None
model_metadata = {}
model_load_state = {
    "lastSuccessfulLoadAt": None,
    "lastSuccessfulDownloadAt": None,
    "lastLoadError": None,
    "artifactSha256": None,
    "artifactStorageType": "none",
    "checksumStatus": "missing",
    "sufficiencyStatus": None,
}
model_lock = threading.Lock()
training_state = {
    "running": False,
    "lastRunAt": None,
    "lastStatus": "idle",
    "lastPromoted": False,
    "lastCandidateVersion": None,
    "lastError": None,
}
_stop_scheduler = threading.Event()


def _is_production() -> bool:
    return os.getenv("ENV", os.getenv("NODE_ENV", "development")).lower() == "production"


def verify_internal_token(x_internal_token: str | None = Header(default=None)):
    expected = os.getenv("REC_ML_INTERNAL_TOKEN", "").strip()
    if not expected:
        if _is_production():
            raise HTTPException(
                status_code=503,
                detail="REC_ML_INTERNAL_TOKEN is not configured on ML service",
            )
        return
    if not x_internal_token or not hmac.compare_digest(x_internal_token, expected):
        raise HTTPException(status_code=401, detail="Unauthorized internal request")


def _is_valid_version(version: str) -> bool:
    return is_valid_model_version(version)


def _generate_candidate_version(prefix: str = "model_cand") -> str:
    stamp = time.strftime("%Y%m%d_%H%M%S", time.gmtime())
    return f"{prefix}_{stamp}_{uuid.uuid4().hex[:6]}"


def _parse_cli_json_output(stdout_text: str, stderr_text: str) -> dict:
    for stream_text in (stdout_text or "", stderr_text or ""):
        lines = [ln.strip() for ln in stream_text.splitlines() if ln.strip()]
        for line in reversed(lines):
            if line.startswith("{") and line.endswith("}"):
                try:
                    parsed = json.loads(line)
                    if isinstance(parsed, dict):
                        return parsed
                except Exception:
                    continue
    err_snippet = (stderr_text or stdout_text or "").strip().replace("\n", " ")[:160]
    return {"ok": False, "reason": f"cli_error:{err_snippet}" if err_snippet else "empty_cli_output"}


def _maybe_fetch_durable_artifact_via_cli() -> bool:
    """
    Retrieves the active production model from private R2/S3 via the compiled
    Node.js CLI bridge (`dist/scripts/ml-artifact-cli.js sync-active`) so fresh
    containers recover durable models without adding boto3.
    No-op unless durable storage and DATABASE_URL are configured.
    """
    strict = os.getenv("REC_ML_ENVIRONMENT", os.getenv("APP_ENV", "")).lower() == "staging" or (
        os.getenv("REC_ML_STRICT_STORAGE_ISOLATION", "").lower() == "true"
    )
    provider = (
        os.getenv("REC_ML_STORAGE_PROVIDER", "")
        if strict
        else os.getenv("REC_ML_STORAGE_PROVIDER", os.getenv("STORAGE_PROVIDER", ""))
    ).lower()
    if provider not in ("s3", "r2"):
        return False
    if not (os.getenv("REC_DATABASE_URL") or os.getenv("DATABASE_URL")):
        return False

    backend_root = os.path.abspath(os.path.join(ML_ROOT_DIR, ".."))
    cli_js = os.path.join(backend_root, "dist/scripts/ml-artifact-cli.js")
    if not os.path.exists(cli_js):
        model_load_state["lastLoadError"] = "artifact_cli_missing"
        return False

    try:
        proc = subprocess.run(
            ["node", cli_js, "sync-active", MODELS_DIR],
            cwd=backend_root,
            capture_output=True,
            text=True,
            timeout=60,
        )
        payload = _parse_cli_json_output(proc.stdout, proc.stderr)
        if proc.returncode == 0 and payload.get("ok") is True:
            model_load_state["artifactStorageType"] = "s3_r2_private"
            model_load_state["lastSuccessfulDownloadAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            print(f"[FastAPI] Synced verified durable model artifact: {payload.get('modelVersion')}")
            return True
        err_reason = str(payload.get("reason", "durable_sync_failed"))
        model_load_state["lastLoadError"] = err_reason
        print(f"[FastAPI] Durable artifact sync skipped ({err_reason}).")
        return False
    except Exception as e:
        model_load_state["lastLoadError"] = f"durable_sync_error:{str(e)[:80]}"
        print(f"[FastAPI] Durable artifact sync failed ({e}).")
        return False


def _compute_file_sha256(file_path: str) -> str:
    hasher = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()


def _download_verified_file(url: str, dest_path: str, max_bytes: int = 50 * 1024 * 1024, expected_sha256: str = "") -> bool:
    if _is_production() and not url.lower().startswith("https://"):
        print("[FastAPI] Refusing non-HTTPS artifact URL in production.")
        return False
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    tmp_path = f"{dest_path}.tmp"
    hasher = hashlib.sha256()
    total = 0
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "SOUQNAA-ML-ArtifactSync/1.0"})
        with urllib.request.urlopen(req, timeout=20) as resp, open(tmp_path, "wb") as out:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError("Artifact exceeds maximum allowed size")
                hasher.update(chunk)
                out.write(chunk)
        if expected_sha256 and not hmac.compare_digest(hasher.hexdigest().lower(), expected_sha256.strip().lower()):
            raise ValueError("Artifact SHA-256 checksum mismatch")
        os.replace(tmp_path, dest_path)
        return True
    except Exception as e:
        print(f"[FastAPI] Artifact download skipped ({e}).")
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass
        return False


def _maybe_fetch_remote_artifact() -> bool:
    """
    Optional persistent artifact hydration for ephemeral container filesystems (e.g. Render).
    No-op unless REC_ML_ARTIFACT_URL and REC_ML_METADATA_URL are explicitly set.
    Stages files into MODELS_DIR only after checksum and version validation pass.
    """
    artifact_url = os.getenv("REC_ML_ARTIFACT_URL", "").strip()
    meta_url = os.getenv("REC_ML_METADATA_URL", "").strip()
    eval_url = os.getenv("REC_ML_EVAL_URL", "").strip()
    expected_sha = os.getenv("REC_ML_ARTIFACT_SHA256", "").strip()
    if not artifact_url or not meta_url:
        return False

    tmp_meta_dest = os.path.join(MODELS_DIR, ".metadata.incoming.json")
    if not _download_verified_file(meta_url, tmp_meta_dest, max_bytes=1024 * 1024):
        model_load_state["lastLoadError"] = "remote_metadata_fetch_failed"
        return False
    try:
        with open(tmp_meta_dest, "r", encoding="utf-8") as f:
            meta = json.load(f)
        version = str(meta.get("modelVersion", ""))
        if not _is_valid_version(version):
            print("[FastAPI] Rejected invalid modelVersion in remote metadata.json.")
            model_load_state["lastLoadError"] = "invalid_remote_model_version"
            try:
                os.remove(tmp_meta_dest)
            except Exception:
                pass
            return False
        meta_sha = str(meta.get("sha256", "")).strip()
        if not expected_sha and meta_sha:
            expected_sha = meta_sha
    except Exception:
        model_load_state["lastLoadError"] = "invalid_remote_metadata_json"
        return False

    model_dest = os.path.join(MODELS_DIR, f"{version}.pkl")
    if not _download_verified_file(
        artifact_url,
        model_dest,
        max_bytes=50 * 1024 * 1024,
        expected_sha256=expected_sha,
    ):
        model_load_state["lastLoadError"] = "remote_artifact_fetch_or_checksum_failed"
        try:
            os.remove(tmp_meta_dest)
        except Exception:
            pass
        return False

    if eval_url:
        _download_verified_file(eval_url, os.path.join(MODELS_DIR, "evaluation_metrics.json"), max_bytes=1024 * 1024)

    os.replace(tmp_meta_dest, os.path.join(MODELS_DIR, "metadata.json"))
    model_load_state["artifactStorageType"] = "persistent_https_object_store"
    model_load_state["lastSuccessfulDownloadAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    return True


def load_active_model(preserve_last_good: bool = True):
    """
    Loads the active model artifact with strict version, integrity (SHA-256),
    and quality-gate checks. When `preserve_last_good=True` and a model is already
    loaded in memory, a missing/corrupted/invalid candidate artifact will NEVER
    replace or wipe the running last-known-good model.
    """
    global model_instance, model_metadata
    with model_lock:
        had_good_model = model_instance is not None

    def _keep_or_clear(err_code: str, candidate_meta: dict | None = None):
        global model_instance, model_metadata
        with model_lock:
            model_load_state["lastLoadError"] = err_code
            if preserve_last_good and model_instance is not None:
                print(f"[FastAPI] Keeping last-known-good model '{model_metadata.get('modelVersion', 'unknown')}' ({err_code}).")
                return
            model_instance = None
            if candidate_meta is not None:
                model_metadata = candidate_meta
            model_load_state["artifactSha256"] = None

    meta_path = os.path.join(MODELS_DIR, 'metadata.json')
    loaded_meta = {}
    if os.path.exists(meta_path):
        try:
            with open(meta_path, 'r', encoding='utf-8') as f:
                loaded_meta = json.load(f)
        except Exception as e:
            print(f"[FastAPI] Warning reading metadata.json ({e}).")
            _keep_or_clear("invalid_metadata_json")
            return

    version = str(loaded_meta.get('modelVersion', 'model_v1'))
    if not _is_valid_version(version):
        _keep_or_clear("invalid_model_version", loaded_meta)
        return

    if _is_production() and loaded_meta.get("dataSource") == "synthetic":
        print("[FastAPI] Refusing to load synthetic model artifact in production.")
        _keep_or_clear("synthetic_artifact_blocked", loaded_meta)
        return

    # Enforce shared authoritative quality & sufficiency gate (missing eval fails closed in production!)
    eval_path = os.path.join(MODELS_DIR, 'evaluation_metrics.json')
    eval_report = None
    if os.path.exists(eval_path):
        try:
            with open(eval_path, 'r', encoding='utf-8') as f:
                eval_report = json.load(f)
        except Exception:
            eval_report = None

    if eval_report:
        model_load_state["sufficiencyStatus"] = eval_report.get("evaluationSufficiencyStatus") or eval_report.get("status")
    else:
        model_load_state["sufficiencyStatus"] = "MISSING"

    if _is_production():
        eligible, reason = validate_model_eligibility(
            eval_report,
            is_production=True,
            require_durable=False,
        )
        if not eligible:
            print(f"[FastAPI] Production model gate rejected load ({reason}).")
            _keep_or_clear(reason, loaded_meta if not had_good_model else None)
            return

    model_path = os.path.join(MODELS_DIR, f"{version}.pkl")
    if not os.path.exists(model_path):
        print("[FastAPI] No model artifact found on disk.")
        _keep_or_clear("artifact_missing", loaded_meta if not had_good_model else None)
        return

    # Verify SHA-256 checksum whenever provided by metadata or environment
    actual_sha = _compute_file_sha256(model_path)
    expected_sha = str(os.getenv("REC_ML_ARTIFACT_SHA256", "") or loaded_meta.get("sha256", "")).strip()
    if expected_sha:
        if not hmac.compare_digest(actual_sha.lower(), expected_sha.lower()):
            print(f"[FastAPI] Artifact SHA-256 mismatch for {version}; rejecting artifact.")
            with model_lock:
                model_load_state["checksumStatus"] = "failed"
            _keep_or_clear("artifact_checksum_mismatch")
            return
        checksum_status = "verified"
    else:
        checksum_status = "missing"

    try:
        class _SafeRecommenderUnpickler(pickle.Unpickler):
            def find_class(self, module, name):
                if name == 'SouqnaHybridRecommender':
                    return train_lightfm.SouqnaHybridRecommender
                return super().find_class(module, name)

        with open(model_path, 'rb') as f:
            loaded_instance = _SafeRecommenderUnpickler(f).load()
        if not hasattr(loaded_instance, "predict") or not callable(loaded_instance.predict):
            raise ValueError("Loaded artifact does not expose a callable predict() method")
        print(f"[FastAPI] Loaded active recommendation model: {version} (sha256={actual_sha[:12]}...)")
    except Exception as e:
        print(f"[FastAPI] Warning loading model ({e}).")
        _keep_or_clear("artifact_corrupted_or_unreadable")
        return

    remote_configured = bool(
        os.getenv("REC_ML_ARTIFACT_URL", "").strip() and os.getenv("REC_ML_METADATA_URL", "").strip()
    )
    with model_lock:
        model_instance = loaded_instance
        model_metadata = loaded_meta
        model_load_state["lastSuccessfulLoadAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        model_load_state["lastLoadError"] = None
        model_load_state["artifactSha256"] = actual_sha
        model_load_state["checksumStatus"] = checksum_status
        model_load_state["artifactStorageType"] = (
            loaded_meta.get("storageType")
            or ("persistent_https_object_store" if remote_configured else "ephemeral_local_disk")
        )


def _run_background_retrain():
    if training_state["running"]:
        return
    if not (os.getenv("REC_DATABASE_URL") or os.getenv("DATABASE_URL")):
        print("[FastAPI] No DATABASE_URL configured; skipping background retrain.")
        return

    training_state["running"] = True
    candidate_version = _generate_candidate_version("model_cand")
    try:
        from train_and_promote import run_pipeline
        result = run_pipeline(model_version=candidate_version, epochs=25, notify_reload=False)
        training_state["lastRunAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        training_state["lastStatus"] = result.get("status", "UNKNOWN")
        training_state["lastPromoted"] = bool(result.get("promoted", False))
        training_state["lastCandidateVersion"] = candidate_version
        training_state["lastError"] = None if result.get("promoted") else str(result.get("gateReason") or "not_promoted")
        if result.get("promoted"):
            _maybe_fetch_durable_artifact_via_cli()
            load_active_model(preserve_last_good=True)
        else:
            print(
                f"[FastAPI] Candidate '{candidate_version}' was not promoted "
                f"(status={training_state['lastStatus']}, reason={result.get('gateReason')}); "
                "skipping model reload."
            )
    except Exception as e:
        training_state["lastRunAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        training_state["lastStatus"] = f"ERROR: {str(e)[:120]}"
        training_state["lastPromoted"] = False
        training_state["lastCandidateVersion"] = candidate_version
        training_state["lastError"] = str(e)[:160]
        print(f"[FastAPI] Background retrain error: {e}")
    finally:
        training_state["running"] = False


def _scheduler_loop():
    train_on_boot = os.getenv("REC_ML_TRAIN_ON_BOOT", "false").lower() == "true"
    interval_hours = float(os.getenv("REC_ML_RETRAIN_INTERVAL_HOURS", "0") or "0")

    if train_on_boot and not _stop_scheduler.is_set():
        # Small delay so Render /health probe finishes first
        if not _stop_scheduler.wait(5):
            _run_background_retrain()

    if interval_hours <= 0:
        return

    interval_seconds = max(300.0, interval_hours * 3600.0)
    while not _stop_scheduler.wait(interval_seconds):
        _run_background_retrain()


@asynccontextmanager
async def lifespan(app: FastAPI):
    _stop_scheduler.clear()
    synced_durable = _maybe_fetch_durable_artifact_via_cli()
    if not synced_durable:
        _maybe_fetch_remote_artifact()
    load_active_model(preserve_last_good=True)
    if (
        os.getenv("REC_ML_TRAIN_ON_BOOT", "false").lower() == "true"
        or float(os.getenv("REC_ML_RETRAIN_INTERVAL_HOURS", "0") or "0") > 0
    ):
        t = threading.Thread(target=_scheduler_loop, daemon=True)
        t.start()
    yield
    _stop_scheduler.set()


app = FastAPI(
    title="SOUQNAA Recommendation Engine API",
    description="Self-hosted Hybrid WARP recommendation inference service",
    version="1.2.0",
    lifespan=lifespan,
)

# Refuse public CORS origins by default — Node.js calls 127.0.0.1:8001 internally
allowed_origins = [
    o.strip()
    for o in os.getenv("REC_ML_ALLOWED_ORIGINS", "http://127.0.0.1:4000,http://localhost:4000").split(",")
    if o.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Authorization", "X-Internal-Token"],
)


@app.get("/health")
async def health_check():
    with model_lock:
        loaded = model_instance is not None
        version = model_metadata.get("modelVersion", "none")
        algo = model_metadata.get("algorithm", "none")
        source = model_metadata.get("dataSource", "unknown")
    return {
        "status": "healthy",
        "service": "souqnaa-ml-recommendations",
        "modelLoaded": loaded,
        "modelVersion": version,
        "algorithm": algo,
        "dataSource": source,
        "lastSuccessfulLoadAt": model_load_state["lastSuccessfulLoadAt"],
        "lastSuccessfulDownloadAt": model_load_state["lastSuccessfulDownloadAt"],
        "lastLoadError": model_load_state["lastLoadError"],
        "artifactSha256": model_load_state["artifactSha256"][:16] if model_load_state["artifactSha256"] else None,
        "artifactStorageType": model_load_state["artifactStorageType"],
        "checksumStatus": model_load_state["checksumStatus"],
        "sufficiencyStatus": model_load_state["sufficiencyStatus"],
        "trainingRunning": training_state["running"],
        "lastTrainingStatus": training_state["lastStatus"],
        "lastTrainingAt": training_state["lastRunAt"],
        "lastTrainingPromoted": training_state["lastPromoted"],
        "lastCandidateVersion": training_state["lastCandidateVersion"],
        "lastTrainingError": training_state["lastError"],
    }


@app.post("/models/reload", dependencies=[Depends(verify_internal_token)])
async def reload_model():
    synced_durable = _maybe_fetch_durable_artifact_via_cli()
    if not synced_durable:
        _maybe_fetch_remote_artifact()
    load_active_model(preserve_last_good=True)
    with model_lock:
        return {
            "success": True,
            "modelLoaded": model_instance is not None,
            "modelVersion": model_metadata.get("modelVersion", "none"),
            "dataSource": model_metadata.get("dataSource", "unknown"),
            "lastLoadError": model_load_state["lastLoadError"],
            "artifactSha256": model_load_state["artifactSha256"][:16] if model_load_state["artifactSha256"] else None,
        }


@app.post("/recommendations/user", response_model=UserRecommendationResponse, dependencies=[Depends(verify_internal_token)])
async def recommend_for_user(req: UserRecommendationRequest):
    with model_lock:
        active = model_instance
        version = model_metadata.get("modelVersion", "model_v1")

    if active is None:
        return UserRecommendationResponse(
            userId=req.userId,
            modelVersion="rule_fallback",
            recommendations=[],
        )

    try:
        raw_recs = active.predict(req.userId)
        limit = max(1, min(100, int(req.limit or 20)))
        clamped = [
            ProductScore(productId=str(pid), score=round(float(score), 4))
            for pid, score in raw_recs[:limit]
        ]
        return UserRecommendationResponse(
            userId=req.userId,
            modelVersion=version,
            recommendations=clamped,
        )
    except Exception:
        raise HTTPException(status_code=500, detail="Recommendation inference failed")


@app.post("/training/trigger", response_model=TrainingTriggerResponse, dependencies=[Depends(verify_internal_token)])
async def trigger_training(req: TrainingTriggerRequest):
    pipeline_name = os.path.basename(req.pipelineName or "train_and_promote.py")
    if pipeline_name not in ALLOWED_TRAINING_SCRIPTS:
        raise HTTPException(status_code=400, detail="Unsupported training script name")

    if pipeline_name == "train_and_promote.py":
        if training_state["running"]:
            return TrainingTriggerResponse(success=True, message="Training is already running")
        t = threading.Thread(target=_run_background_retrain, daemon=True)
        t.start()
        return TrainingTriggerResponse(success=True, message="Launched gated training pipeline")

    script_path = os.path.join(TRAINING_DIR, pipeline_name)
    if not os.path.exists(script_path):
        raise HTTPException(status_code=404, detail="Training script not found")

    try:
        subprocess.Popen([sys.executable, script_path], cwd=TRAINING_DIR)
        return TrainingTriggerResponse(
            success=True,
            message=f"Launched offline training script: {pipeline_name}",
        )
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to launch training script")


if __name__ == "__main__":
    import uvicorn
    # Bind strictly to localhost inside the unified container (never publicly exposed)
    host = os.getenv("REC_ML_HOST", "127.0.0.1")
    port = int(os.getenv("REC_ML_PORT", "8001"))
    uvicorn.run("main:app", host=host, port=port, reload=False)
