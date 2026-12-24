"""
SOUQNAA — Recommendation Training Pipeline
Step 7: export_model.py
Validates non-synthetic real-catalog provenance, packages model metadata,
and registers the model in PostgreSQL using the real schema from DATABASE_URL.
"""

import argparse
import os
import sys
import json
import psycopg2
from dotenv import load_dotenv

OUTPUT_DIR = os.path.dirname(os.path.abspath(__file__))
if OUTPUT_DIR not in sys.path:
    sys.path.insert(0, OUTPUT_DIR)

try:
    from .build_dataset import parse_database_url, is_synthetic_product_list
except (ImportError, ValueError):
    from build_dataset import parse_database_url, is_synthetic_product_list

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


def export_and_register_model(allow_synthetic: bool = False):
    meta_path = os.path.join(MODELS_DIR, 'metadata.json')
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

    eval_path = os.path.join(MODELS_DIR, 'evaluation_metrics.json')
    if os.path.exists(eval_path):
        with open(eval_path, 'r', encoding='utf-8') as f:
            meta['metrics'] = json.load(f)

    model_version = meta.get('modelVersion', 'model_v1')
    algorithm = meta.get('algorithm', 'LIGHTFM_WARP_HYBRID')
    artifact_path = os.path.join(MODELS_DIR, f"{model_version}.pkl")
    if not os.path.exists(artifact_path):
        raise FileNotFoundError(f"Model artifact not found at {artifact_path}")

    parameters = json.dumps(meta.get('parameters', {}))
    metrics = json.dumps(meta.get('metrics', {}))
    training_range = meta.get('dataSource', 'postgresql')

    raw_db_url = os.getenv("REC_DATABASE_URL") or os.getenv("DATABASE_URL")
    db_url, schema = parse_database_url(raw_db_url)
    print(f"[export_model] Registering {model_version} into {schema}.RecommendationModel...")

    conn = None
    try:
        conn = psycopg2.connect(db_url)
        cursor = conn.cursor()

        cursor.execute(f"""
            UPDATE "{schema}"."RecommendationModel"
            SET "isProduction" = false
            WHERE "isProduction" = true
        """)

        cursor.execute(f"""
            INSERT INTO "{schema}"."RecommendationModel"
            ("id", "modelVersion", "algorithm", "status", "artifactPath",
             "parameters", "metrics", "trainingDataRange", "isProduction", "trainedAt")
            VALUES (gen_random_uuid(), %s, %s, 'ACTIVE', %s, %s, %s, %s, true, NOW())
            ON CONFLICT ("modelVersion") DO UPDATE
            SET "status" = 'ACTIVE',
                "artifactPath" = EXCLUDED."artifactPath",
                "parameters" = EXCLUDED."parameters",
                "metrics" = EXCLUDED."metrics",
                "trainingDataRange" = EXCLUDED."trainingDataRange",
                "isProduction" = true,
                "trainedAt" = NOW()
        """, (model_version, algorithm, artifact_path, parameters, metrics, training_range))

        conn.commit()
        print(f"[export_model] Successfully registered {model_version} as production model in {schema}.RecommendationModel.")
    finally:
        if conn:
            conn.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Register trained recommendation model in PostgreSQL.')
    parser.add_argument('--allow-synthetic', action='store_true')
    args = parser.parse_args()
    export_and_register_model(allow_synthetic=args.allow_synthetic)
