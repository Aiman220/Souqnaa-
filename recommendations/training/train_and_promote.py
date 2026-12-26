"""
SOUQNAA — Recommendation Training Pipeline
Orchestrates real-data extraction, feature alignment, similarity graph build,
hybrid WARP training, leak-free holdout evaluation, and gated DB registration.

By default, ONLY promotes the trained model to PostgreSQL (RecommendationModel)
when held-out NDCG@10 strictly beats the popularity baseline.
Safe to run inside a Render web service background loop or a Render Cron Job.
"""

import argparse
import os
import sys
import json
import time
import uuid
import urllib.request

OUTPUT_DIR = os.path.dirname(os.path.abspath(__file__))
if OUTPUT_DIR not in sys.path:
    sys.path.insert(0, OUTPUT_DIR)

try:
    from .build_dataset import build_dataset
    from .build_features import build_features
    from .train_similarity import train_similarity
    from .train_lightfm import train_lightfm
    from .evaluate import run_evaluation
    from .export_model import register_staged_model, promote_model
    from .promotion_gate import validate_model_eligibility
except (ImportError, ValueError):
    from build_dataset import build_dataset
    from build_features import build_features
    from train_similarity import train_similarity
    from train_lightfm import train_lightfm
    from evaluate import run_evaluation
    from export_model import register_staged_model, promote_model
    from promotion_gate import validate_model_eligibility


def _notify_reload_if_configured():
    reload_url = os.getenv("REC_ML_RELOAD_URL")
    token = os.getenv("REC_ML_INTERNAL_TOKEN", "")
    if not reload_url:
        return
    try:
        headers = {"Content-Type": "application/json"}
        if token:
            headers["X-Internal-Token"] = token
        req = urllib.request.Request(reload_url, data=b"{}", headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=10) as resp:
            print(f"[train_and_promote] Reload notified ({resp.status}).")
    except Exception as e:
        print(f"[train_and_promote] Reload notification skipped: {e}")


def _default_candidate_version() -> str:
    return f"model_cand_{time.strftime('%Y%m%d_%H%M%S', time.gmtime())}_{uuid.uuid4().hex[:6]}"


def run_pipeline(
    model_version: str | None = None,
    epochs: int = 25,
    force_register: bool = False,
    notify_reload: bool = False,
) -> dict:
    model_version = (model_version or "").strip() or _default_candidate_version()
    print(f"[train_and_promote] Candidate version: {model_version}")
    print("[train_and_promote] Step 1/5: Extracting real PostgreSQL dataset...")
    df_interactions, df_products = build_dataset(allow_synthetic=False)
    if df_interactions.empty or df_products.empty:
        print("[train_and_promote] No positive interactions yet; keeping rule-based engine active.")
        return {"status": "NO_INTERACTIONS", "promoted": False, "modelVersion": model_version}

    print("[train_and_promote] Step 2/5: Building aligned item features...")
    build_features()

    print("[train_and_promote] Step 3/5: Computing cosine similarity graph...")
    train_similarity()

    print("[train_and_promote] Step 4/5: Training candidate hybrid WARP model...")
    train_lightfm(model_version=model_version, epochs=epochs)

    print("[train_and_promote] Step 5/5: Running leak-free holdout evaluation vs popularity...")
    report = run_evaluation()

    status = report.get("status", "UNKNOWN")
    sufficiency_passed = bool(report.get("sufficiencyPassed", False))
    beats_baseline = bool(report.get("beatsPopularityNDCG10", False))

    # Shared authoritative gate: force_register CANNOT bypass production safety or INSUFFICIENT_DATA
    eligible, gate_reason = validate_model_eligibility(
        report,
        is_production=True,
        require_durable=False,
    )
    if not eligible:
        print(
            f"[train_and_promote] Skipping promotion of {model_version} "
            f"(reason={gate_reason}, status={status}, sufficiencyPassed={sufficiency_passed}, "
            f"force_register_ignored={force_register}). Rule-based engine remains primary."
        )
        return {
            "status": status,
            "promoted": False,
            "gateReason": gate_reason,
            "sufficiencyPassed": sufficiency_passed,
            "beatsPopularityNDCG10": beats_baseline,
            "modelVersion": model_version,
            "metrics": report,
        }

    # Separate registration (STAGED + durable upload/verify) from production promotion
    reg = register_staged_model(allow_synthetic=False, require_durable_store=True)
    promote_res = promote_model(reg["modelVersion"], require_durable_store=True)
    if notify_reload:
        _notify_reload_if_configured()
    return {
        "status": status,
        "promoted": bool(promote_res.get("promoted", False)),
        "gateReason": "ok",
        "sufficiencyPassed": True,
        "beatsPopularityNDCG10": beats_baseline,
        "modelVersion": reg["modelVersion"],
        "metrics": report,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run gated real-data recommendation training pipeline.")
    parser.add_argument("--version", default="")
    parser.add_argument("--epochs", type=int, default=25)
    parser.add_argument("--force-register", action="store_true", help="Ignored by production safety gate")
    parser.add_argument("--notify-reload", action="store_true")
    args = parser.parse_args()

    try:
        result = run_pipeline(
            model_version=args.version,
            epochs=args.epochs,
            force_register=args.force_register,
            notify_reload=args.notify_reload,
        )
        print(json.dumps({"summary": {k: v for k, v in result.items() if k != "metrics"}}, indent=2))
    except Exception as exc:
        print(f"[train_and_promote] Pipeline error: {exc}", file=sys.stderr)
        sys.exit(1)
