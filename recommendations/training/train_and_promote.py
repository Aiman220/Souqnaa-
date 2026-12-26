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
    from .export_model import export_and_register_model
except (ImportError, ValueError):
    from build_dataset import build_dataset
    from build_features import build_features
    from train_similarity import train_similarity
    from train_lightfm import train_lightfm
    from evaluate import run_evaluation
    from export_model import export_and_register_model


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


def run_pipeline(
    model_version: str = "model_v1",
    epochs: int = 25,
    force_register: bool = False,
    notify_reload: bool = False,
) -> dict:
    print("[train_and_promote] Step 1/5: Extracting real PostgreSQL dataset...")
    df_interactions, df_products = build_dataset(allow_synthetic=False)
    if df_interactions.empty or df_products.empty:
        print("[train_and_promote] No positive interactions yet; keeping rule-based engine active.")
        return {"status": "NO_INTERACTIONS", "promoted": False}

    print("[train_and_promote] Step 2/5: Building aligned item features...")
    build_features()

    print("[train_and_promote] Step 3/5: Computing cosine similarity graph...")
    train_similarity()

    print("[train_and_promote] Step 4/5: Training candidate hybrid WARP model...")
    train_lightfm(model_version=model_version, epochs=epochs)

    print("[train_and_promote] Step 5/5: Running leak-free holdout evaluation vs popularity...")
    report = run_evaluation()

    status = report.get("status", "UNKNOWN")
    sufficiency_passed = bool(report.get("sufficiencyPassed", status == "EVALUATED_HOLDOUT"))
    pair_overlap = int(report.get("pairOverlapCount", 0) or 0)
    beats_baseline = bool(report.get("beatsPopularityNDCG10", False))
    allow_below = os.getenv("REC_ML_ALLOW_BELOW_BASELINE", "").lower() == "true"

    if status == "EVALUATED_HOLDOUT" and sufficiency_passed and pair_overlap == 0 and (beats_baseline or force_register or allow_below):
        print(
            f"[train_and_promote] Promoting {model_version} "
            f"(beatsPopularity={beats_baseline}, sufficiencyPassed={sufficiency_passed}, force={force_register}, allowBelow={allow_below})..."
        )
        export_and_register_model(allow_synthetic=False)
        if notify_reload:
            _notify_reload_if_configured()
        return {"status": status, "promoted": True, "beatsPopularityNDCG10": beats_baseline, "metrics": report}

    print(
        f"[train_and_promote] Skipping promotion of {model_version} "
        f"(status={status}, sufficiencyPassed={sufficiency_passed}, pairOverlap={pair_overlap}, "
        f"beatsPopularityNDCG10={beats_baseline}). Rule-based engine remains primary."
    )
    return {
        "status": status,
        "promoted": False,
        "sufficiencyPassed": sufficiency_passed,
        "beatsPopularityNDCG10": beats_baseline,
        "metrics": report,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run gated real-data recommendation training pipeline.")
    parser.add_argument("--version", default="model_v1")
    parser.add_argument("--epochs", type=int, default=25)
    parser.add_argument("--force-register", action="store_true")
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
