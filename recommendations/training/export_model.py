"""
SOUQNAA — Recommendation Training Pipeline
Step 7: export_model.py
Validates non-synthetic real-catalog provenance, packages model metadata,
and registers the model in PostgreSQL using the real schema from DATABASE_URL.
"""

import argparse
import hashlib
import os
import subprocess
import sys
import json
import psycopg2
from dotenv import load_dotenv

OUTPUT_DIR = os.path.dirname(os.path.abspath(__file__))
if OUTPUT_DIR not in sys.path:
    sys.path.insert(0, OUTPUT_DIR)

try:
    from .build_dataset import parse_database_url, is_synthetic_product_list
    from .promotion_gate import validate_model_eligibility, is_valid_model_version, is_production_env
except (ImportError, ValueError):
    from build_dataset import parse_database_url, is_synthetic_product_list
    from promotion_gate import validate_model_eligibility, is_valid_model_version, is_production_env

if hasattr(sys.stdout, 'reconfigure'):
    try:
        getattr(sys.stdout, 'reconfigure')(encoding='utf-8')
    except Exception:
        pass
if hasattr(sys.stderr, 'reconfigure'):
    try:
        getattr(sys.stderr, 'reconfigure')(encoding='utf-8')
    except Exception:
        pass

env_path = os.path.join(OUTPUT_DIR, '../../.env')
if os.path.exists(env_path):
    load_dotenv(env_path)
else:
    load_dotenv()

DATA_DIR = os.path.join(OUTPUT_DIR, '../data')
MODELS_DIR = os.path.join(OUTPUT_DIR, '../models')


def _compute_sha256(file_path: str) -> str:
    hasher = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()


def _parse_cli_json_output(stdout_text: str, stderr_text: str) -> dict:
    """Extracts the last valid JSON object from stdout or stderr (never swallows real errors)."""
    for stream_text in (stdout_text or '', stderr_text or ''):
        lines = [ln.strip() for ln in stream_text.splitlines() if ln.strip()]
        for line in reversed(lines):
            if line.startswith('{') and line.endswith('}'):
                try:
                    parsed = json.loads(line)
                    if isinstance(parsed, dict):
                        return parsed
                except Exception:
                    continue
    err_snippet = (stderr_text or stdout_text or '').strip().replace('\n', ' ')[:160]
    return {'ok': False, 'reason': f'cli_error:{err_snippet}' if err_snippet else 'empty_cli_output'}


def _is_bucket_allowed(bucket: str, env_name: str, strict: bool) -> bool:
    b = (bucket or '').strip().lower()
    if not b:
        return False
    if strict and b == 'sogana':
        return False
    if env_name == 'staging' and (b == 'sogana' or b == 'souqnaa-ml-production' or b.endswith('-production') or b.endswith('-prod')):
        return False
    if env_name == 'production' and (b == 'souqnaa-ml-staging' or b.endswith('-staging') or (strict and b == 'sogana')):
        return False
    return True


def _upload_to_durable_store(models_dir: str) -> dict:
    """
    Uploads model binary + metadata + evaluation report to the private S3/R2 store
    using the compiled Node.js CLI bridge (`dist/scripts/ml-artifact-cli.js`).
    """
    backend_root = os.path.abspath(os.path.join(OUTPUT_DIR, '../..'))
    cli_js = os.path.join(backend_root, 'dist/scripts/ml-artifact-cli.js')
    if not os.path.exists(cli_js):
        return {'ok': False, 'reason': 'artifact_cli_not_compiled'}
    cmd = ['node', cli_js, 'upload', models_dir]
    try:
        proc = subprocess.run(cmd, cwd=backend_root, capture_output=True, text=True, timeout=120)
        payload = _parse_cli_json_output(proc.stdout, proc.stderr)
        if proc.returncode != 0 and payload.get('ok'):
            payload['ok'] = False
        if proc.returncode != 0 and not payload.get('reason'):
            payload['reason'] = f'cli_exit_{proc.returncode}'
        return payload
    except Exception as e:
        return {'ok': False, 'reason': f'upload_bridge_error:{str(e)[:120]}'}


def register_staged_model(
    allow_synthetic: bool = False,
    require_durable_store: bool | None = None,
    models_dir: str | None = None,
) -> dict:
    """
    Registers a candidate model as STAGED (`isProduction = false`).
    Does NOT promote to production and refuses to overwrite an existing production version.
    """
    target_models_dir = models_dir or MODELS_DIR
    meta_path = os.path.join(target_models_dir, 'metadata.json')
    if not os.path.exists(meta_path):
        raise FileNotFoundError(f"metadata.json not found at {meta_path}. Run train_lightfm.py first.")

    products_path = os.path.join(DATA_DIR, 'products.json')
    if os.path.exists(products_path):
        with open(products_path, 'r', encoding='utf-8') as f:
            products = json.load(f)
        if is_synthetic_product_list(products) and not allow_synthetic:
            raise RuntimeError(
                "[export_model] Refusing to register a model trained on synthetic prod_001-style data. "
                "Re-run build_dataset.py against the real PostgreSQL catalog first."
            )

    with open(meta_path, 'r', encoding='utf-8') as f:
        meta = json.load(f)

    eval_path = os.path.join(target_models_dir, 'evaluation_metrics.json')
    eval_report = None
    if os.path.exists(eval_path):
        with open(eval_path, 'r', encoding='utf-8') as f:
            eval_report = json.load(f)
            meta['metrics'] = eval_report

    model_version = str(meta.get('modelVersion', '')).strip()
    if not is_valid_model_version(model_version):
        raise ValueError(f"[export_model] Invalid modelVersion: {model_version}")
    algorithm = meta.get('algorithm', 'LIGHTFM_WARP_HYBRID')
    local_artifact_path = os.path.join(target_models_dir, f"{model_version}.pkl")
    if not os.path.exists(local_artifact_path):
        raise FileNotFoundError(f"Model artifact not found at {local_artifact_path}")

    artifact_sha256 = _compute_sha256(local_artifact_path)
    meta['sha256'] = artifact_sha256
    meta['sizeBytes'] = os.path.getsize(local_artifact_path)
    with open(meta_path, 'w', encoding='utf-8') as f:
        json.dump(meta, f, indent=2)

    if require_durable_store is None:
        require_durable_store = os.getenv('REC_ML_REQUIRE_DURABLE_STORE', 'true').lower() == 'true'

    env_name = (
        os.getenv('REC_ML_ENVIRONMENT')
        or os.getenv('APP_ENV')
        or os.getenv('NODE_ENV')
        or 'development'
    ).strip().lower()
    strict_isolation = (
        (os.getenv('REC_ML_ENVIRONMENT') or os.getenv('APP_ENV') or '').strip().lower() == 'staging'
        or os.getenv('REC_ML_STRICT_STORAGE_ISOLATION', '').strip().lower() == 'true'
    )
    if strict_isolation:
        storage_provider = os.getenv('REC_ML_STORAGE_PROVIDER', '').strip().lower()
        target_bucket = os.getenv('REC_ML_S3_BUCKET', '').strip()
        durable_configured = (
            storage_provider in ('s3', 'r2')
            and bool(os.getenv('REC_ML_S3_ACCESS_KEY_ID', '').strip())
            and bool(os.getenv('REC_ML_S3_SECRET_ACCESS_KEY', '').strip())
            and bool(os.getenv('REC_ML_S3_ENDPOINT', '').strip())
            and _is_bucket_allowed(target_bucket, env_name, True)
        )
    else:
        storage_provider = os.getenv('REC_ML_STORAGE_PROVIDER', os.getenv('STORAGE_PROVIDER', 'local')).strip().lower()
        target_bucket = (
            os.getenv('REC_ML_S3_BUCKET')
            or os.getenv('AWS_S3_BUCKET')
            or os.getenv('R2_BUCKET')
            or ''
        ).strip()
        durable_configured = storage_provider in ('s3', 'r2') and bool(
            os.getenv('REC_ML_S3_ACCESS_KEY_ID')
            or os.getenv('AWS_ACCESS_KEY_ID')
            or os.getenv('R2_ACCESS_KEY_ID')
        )

    artifact_path = local_artifact_path
    storage_type = 'ephemeral_local_disk'
    if durable_configured:
        upload_res = _upload_to_durable_store(target_models_dir)
        if not upload_res.get('ok'):
            reason = upload_res.get('reason', 'unknown')
            raise RuntimeError(
                f"[export_model] Refusing registration: durable artifact upload/verification failed ({reason})."
            )
        artifact_path = upload_res.get('storageUri') or local_artifact_path
        storage_type = 's3_r2_private'
        meta['storageType'] = storage_type
        meta['durableUri'] = artifact_path
        with open(meta_path, 'w', encoding='utf-8') as f:
            json.dump(meta, f, indent=2)
    elif require_durable_store and is_production_env():
        raise RuntimeError(
            "[export_model] Refusing durable registration without object storage configured "
            "(set REC_ML_STORAGE_PROVIDER=s3 + dedicated bucket credentials)."
        )

    params_obj = dict(meta.get('parameters', {}))
    params_obj['sha256'] = artifact_sha256
    params_obj['storageType'] = storage_type
    params_obj['durable'] = storage_type == 's3_r2_private'

    parameters = json.dumps(params_obj)
    metrics = json.dumps(meta.get('metrics', {}))
    training_range = meta.get('dataSource', 'postgresql')

    raw_db_url = os.getenv("REC_DATABASE_URL") or os.getenv("DATABASE_URL")
    db_url, schema = parse_database_url(raw_db_url)
    print(f"[export_model] Registering candidate {model_version} as STAGED (isProduction=false) in {schema}.RecommendationModel...")

    conn = None
    try:
        conn = psycopg2.connect(db_url)
        cursor = conn.cursor()

        # Protect any existing production model row from overwrite
        cursor.execute(f"""
            SELECT "isProduction" FROM "{schema}"."RecommendationModel"
            WHERE "modelVersion" = %s
        """, (model_version,))
        existing = cursor.fetchone()
        if existing and existing[0] is True:
            raise RuntimeError(f"[export_model] Refusing to overwrite existing production model version '{model_version}'.")

        cursor.execute(f"""
            INSERT INTO "{schema}"."RecommendationModel"
            ("id", "modelVersion", "algorithm", "status", "artifactPath",
             "parameters", "metrics", "trainingDataRange", "isProduction", "trainedAt")
            VALUES (gen_random_uuid(), %s, %s, 'STAGED', %s, %s, %s, %s, false, NOW())
            ON CONFLICT ("modelVersion") DO UPDATE
            SET "status" = 'STAGED',
                "artifactPath" = EXCLUDED."artifactPath",
                "parameters" = EXCLUDED."parameters",
                "metrics" = EXCLUDED."metrics",
                "trainingDataRange" = EXCLUDED."trainingDataRange",
                "isProduction" = false,
                "trainedAt" = NOW()
            WHERE "{schema}"."RecommendationModel"."isProduction" = false
        """, (model_version, algorithm, artifact_path, parameters, metrics, training_range))

        conn.commit()
        print(f"[export_model] Registered {model_version} as STAGED (not promoted).")
        return {
            "modelVersion": model_version,
            "artifactPath": artifact_path,
            "storageType": storage_type,
            "sha256": artifact_sha256,
            "metrics": eval_report,
            "isProduction": False,
        }
    finally:
        if conn:
            conn.close()


def promote_model(model_version: str, *, require_durable_store: bool = True) -> dict:
    """
    Promotes an ALREADY-REGISTERED candidate model to production ONLY after the
    authoritative promotion_gate passes (valid holdout metrics, sufficiencyPassed=True,
    zero leakage, verified durable artifact + SHA-256).
    """
    if not is_valid_model_version(model_version):
        raise ValueError(f"[promote_model] Invalid modelVersion: {model_version}")

    raw_db_url = os.getenv("REC_DATABASE_URL") or os.getenv("DATABASE_URL")
    db_url, schema = parse_database_url(raw_db_url)
    conn = None
    try:
        conn = psycopg2.connect(db_url)
        cursor = conn.cursor()
        cursor.execute(f"""
            SELECT "artifactPath", "parameters", "metrics", "isProduction"
            FROM "{schema}"."RecommendationModel"
            WHERE "modelVersion" = %s
        """, (model_version,))
        row = cursor.fetchone()
        if not row:
            raise RuntimeError(f"[promote_model] Candidate model '{model_version}' is not registered.")
        artifact_path, params_raw, metrics_raw, already_prod = row
        if already_prod is True:
            raise RuntimeError(f"[promote_model] Model '{model_version}' is already production; refusing overwrite.")

        params = json.loads(params_raw) if params_raw else {}
        metrics = json.loads(metrics_raw) if metrics_raw else None
        storage_type = params.get("storageType") or ("s3_r2_private" if str(artifact_path or "").startswith("s3://") else "ephemeral_local_disk")
        sha = params.get("sha256")

        eligible, reason = validate_model_eligibility(
            metrics,
            is_production=True,
            require_durable=require_durable_store,
            storage_type=storage_type,
            artifact_sha256=sha,
        )
        if not eligible:
            raise RuntimeError(f"[promote_model] Production promotion rejected by quality gate ({reason}).")

        cursor.execute(f"""
            UPDATE "{schema}"."RecommendationModel"
            SET "isProduction" = false, "status" = 'ARCHIVED'
            WHERE "isProduction" = true
        """)
        cursor.execute(f"""
            UPDATE "{schema}"."RecommendationModel"
            SET "status" = 'ACTIVE', "isProduction" = true
            WHERE "modelVersion" = %s
        """, (model_version,))
        conn.commit()
        print(f"[promote_model] Promoted {model_version} to production (verified gate + durable artifact).")
        return {"promoted": True, "modelVersion": model_version, "storageType": storage_type, "sha256": sha}
    finally:
        if conn:
            conn.close()


def export_and_register_model(allow_synthetic: bool = False, require_durable_store: bool | None = None):
    """Backward-compatible alias that safely registers as STAGED only (never auto-promotes)."""
    return register_staged_model(allow_synthetic=allow_synthetic, require_durable_store=require_durable_store)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Register trained candidate recommendation model as STAGED.')
    parser.add_argument('--allow-synthetic', action='store_true')
    parser.add_argument('--promote', action='store_true', help='Attempt gated promotion after STAGED registration')
    args = parser.parse_args()
    reg = register_staged_model(allow_synthetic=args.allow_synthetic)
    if args.promote:
        promote_model(reg["modelVersion"], require_durable_store=True)
