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
import shutil
import sys
import json
import time
import uuid
import urllib.request

OUTPUT_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.abspath(os.path.join(OUTPUT_DIR, '../models'))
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


def _write_latest_candidate_status(payload: dict) -> None:
    try:
        os.makedirs(MODELS_DIR, exist_ok=True)
        dest = os.path.join(MODELS_DIR, "latest_candidate.json")
        tmp = f"{dest}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        os.replace(tmp, dest)
    except Exception as exc:
        print(f"[train_and_promote] Warning writing latest_candidate.json: {exc}")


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
        result = {
            "status": "NO_INTERACTIONS",
            "promoted": False,
            "gateReason": "no_interactions",
            "modelVersion": model_version,
            "trainedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        _write_latest_candidate_status(result)
        return result

    print("[train_and_promote] Step 2/5: Building aligned item features...")
    build_features()

    print("[train_and_promote] Step 3/5: Computing cosine similarity graph...")
    train_similarity()

    # Stage candidate artifacts in an isolated directory so rejected candidates NEVER
    # overwrite active metadata.json / evaluation_metrics.json or leak .pkl files on disk.
    candidate_dir = os.path.join(MODELS_DIR, "candidates", model_version)
    os.makedirs(candidate_dir, exist_ok=True)

    try:
        print("[train_and_promote] Step 4/5: Training candidate hybrid WARP model (isolated staging dir)...")
        train_lightfm(model_version=model_version, epochs=epochs, output_dir=candidate_dir)

        print("[train_and_promote] Step 5/5: Running leak-free holdout evaluation vs popularity...")
        report = run_evaluation(models_dir=candidate_dir)

        status = report.get("status", "UNKNOWN")
        sufficiency_passed = bool(report.get("sufficiencyPassed", False))
        beats_baseline = bool(report.get("beatsPopularityNDCG10", False))

        # Shared authoritative gate: force_register CANNOT bypass production safety or INSUFFICIENT_DATA
        eligible, gate_reason = validate_model_eligibility(
            report,
            is_production=True,
            require_durable=False,
        )
        summary_record = {
            "modelVersion": model_version,
            "status": status,
            "promoted": False,
            "gateReason": gate_reason,
            "evaluationSufficiencyStatus": report.get("evaluationSufficiencyStatus"),
            "sufficiencyPassed": sufficiency_passed,
            "sufficiencyReasons": report.get("sufficiencyReasons") or [],
            "beatsPopularityNDCG10": beats_baseline,
            "ndcg10": report.get("NDCG@10"),
            "popularityBaselineNdcg10": (report.get("popularityBaseline") or {}).get("NDCG@10"),
            "sampleSizes": report.get("sampleSizes"),
            "trainedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        if not eligible:
            print(
                f"[train_and_promote] Skipping promotion of {model_version} "
                f"(reason={gate_reason}, status={status}, sufficiencyPassed={sufficiency_passed}, "
                f"force_register_ignored={force_register}). Active model files left untouched."
            )
            _write_latest_candidate_status(summary_record)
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
        try:
            reg = register_staged_model(
                allow_synthetic=False,
                require_durable_store=True,
                models_dir=candidate_dir,
            )
            promote_res = promote_model(reg["modelVersion"], require_durable_store=True)
        except Exception as upload_or_promote_exc:
            summary_record["promoted"] = False
            summary_record["gateReason"] = f"upload_or_promote_failed:{str(upload_or_promote_exc)[:160]}"
            _write_latest_candidate_status(summary_record)
            raise
        promoted = bool(promote_res.get("promoted", False))
        if promoted:
            os.makedirs(MODELS_DIR, exist_ok=True)
            for fname in (f"{reg['modelVersion']}.pkl", "evaluation_metrics.json", "metadata.json"):
                src = os.path.join(candidate_dir, fname)
                if os.path.exists(src):
                    dst = os.path.join(MODELS_DIR, fname)
                    tmp = f"{dst}.tmp"
                    shutil.copy2(src, tmp)
                    os.replace(tmp, dst)
        summary_record["promoted"] = promoted
        summary_record["gateReason"] = "ok"
        summary_record["storageType"] = reg.get("storageType")
        summary_record["sha256"] = reg.get("sha256")
        _write_latest_candidate_status(summary_record)
        if promoted and notify_reload:
            _notify_reload_if_configured()
        return {
            "status": status,
            "promoted": promoted,
            "gateReason": "ok",
            "sufficiencyPassed": True,
            "beatsPopularityNDCG10": beats_baseline,
            "modelVersion": reg["modelVersion"],
            "metrics": report,
        }
    finally:
        # Always remove temporary staging directory to prevent unbounded disk usage on ephemeral hosts
        shutil.rmtree(candidate_dir, ignore_errors=True)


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
