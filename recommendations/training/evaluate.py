"""
SOUQNAA — Recommendation Training Pipeline
Step 6: evaluate.py
Performs leak-free held-out evaluation (time-based per-user split when raw timestamps exist)
and compares SouqnaHybridRecommender against a real popularity baseline across K = 5, 10, 20.
"""

import os
import json
import sys
import numpy as np
import pandas as pd
from scipy import sparse

OUTPUT_DIR = os.path.dirname(os.path.abspath(__file__))
if OUTPUT_DIR not in sys.path:
    sys.path.insert(0, OUTPUT_DIR)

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

DATA_DIR = os.path.join(OUTPUT_DIR, '../data')
MODELS_DIR = os.path.join(OUTPUT_DIR, '../models')


def dcg_at_k(r, k):
    r = np.asarray(r, dtype=float)[:k]
    if r.size:
        return float(np.sum(r / np.log2(np.arange(2, r.size + 2))))
    return 0.0


def ndcg_at_k(actual, predicted, k):
    r = [1 if item in actual else 0 for item in predicted[:k]]
    dcg = dcg_at_k(r, k)
    ideal_r = sorted([1] * min(len(actual), k) + [0] * max(0, k - len(actual)), reverse=True)
    idcg = dcg_at_k(ideal_r, k)
    if not idcg:
        return 0.0
    return float(dcg / idcg)


def precision_at_k(actual, predicted, k):
    if not actual:
        return 0.0
    pred_k = predicted[:k]
    hits = len(set(pred_k) & set(actual))
    return float(hits / float(k))


def recall_at_k(actual, predicted, k):
    if not actual:
        return 0.0
    pred_k = predicted[:k]
    hits = len(set(pred_k) & set(actual))
    return float(hits / float(len(actual)))


def average_precision_at_k(actual, predicted, k):
    if not actual:
        return 0.0
    score = 0.0
    num_hits = 0.0
    for i, p in enumerate(predicted[:k]):
        if p in actual:
            num_hits += 1.0
            score += num_hits / (i + 1.0)
    return float(score / min(len(actual), k))


def leak_free_split(df_raw_or_agg: pd.DataFrame, holdout_ratio: float = 0.2):
    """
    Splits interactions strictly BEFORE training:
    - If 'timestamp' exists, sorts chronologically and holds out the most recent events per user
      (only for users with >= 2 distinct products).
    - Otherwise performs a deterministic per-user holdout split.
    Ensures zero user-product pair overlap between train and test when possible.
    """
    df = df_raw_or_agg.copy()
    df['user_id'] = df['user_id'].astype(str)
    df['product_id'] = df['product_id'].astype(str)
    df['weight'] = pd.to_numeric(df['weight'], errors='coerce').fillna(0.0)

    has_ts = 'timestamp' in df.columns and df['timestamp'].notna().any()
    if has_ts:
        df['_ts'] = pd.to_datetime(df['timestamp'], errors='coerce', utc=True)
        df = df.sort_values('_ts', na_position='first').reset_index(drop=True)
    else:
        df = df.sample(frac=1.0, random_state=42).reset_index(drop=True)

    train_rows = []
    test_rows = []

    for _, group in df.groupby('user_id', sort=False):
        # Deduplicate to distinct products in chronological order (keep latest for holdout)
        distinct_products = list(dict.fromkeys(group['product_id'].tolist()))
        if len(distinct_products) < 2:
            train_rows.append(group)
            continue

        n_test = max(1, int(round(len(distinct_products) * holdout_ratio)))
        test_pids = set(distinct_products[-n_test:])
        train_part = group[~group['product_id'].isin(test_pids)]
        test_part = group[group['product_id'].isin(test_pids)]
        if train_part.empty:
            train_rows.append(group)
        else:
            train_rows.append(train_part)
            test_rows.append(test_part)

    train_df = pd.concat(train_rows, ignore_index=True) if train_rows else df.iloc[0:0]
    test_df = pd.concat(test_rows, ignore_index=True) if test_rows else df.iloc[0:0]

    # Aggregate train interactions cleanly
    if not train_df.empty:
        train_agg = train_df.groupby(['user_id', 'product_id'], as_index=False)['weight'].sum()
        train_agg = train_agg[train_agg['weight'] > 0].reset_index(drop=True)
    else:
        train_agg = pd.DataFrame(columns=['user_id', 'product_id', 'weight'])

    if not test_df.empty:
        test_agg = test_df.groupby(['user_id', 'product_id'], as_index=False)['weight'].sum()
        test_agg = test_agg[test_agg['weight'] > 0].reset_index(drop=True)
    else:
        test_agg = pd.DataFrame(columns=['user_id', 'product_id', 'weight'])

    return train_agg, test_agg


def calculate_metrics(predict_fn, test_interactions, all_products, k_values=None):
    if k_values is None:
        k_values = [5, 10, 20]

    user_actuals = {}
    for user_id, group in test_interactions.groupby('user_id'):
        user_actuals[str(user_id)] = set(group['product_id'].astype(str).tolist())

    results = {}
    for k in k_values:
        results[f"Precision@{k}"] = []
        results[f"Recall@{k}"] = []
        results[f"MAP@{k}"] = []
        results[f"NDCG@{k}"] = []
        results[f"HitRate@{k}"] = []

    recommended_items_all = set()

    for user_id, actual_items in user_actuals.items():
        recs = predict_fn(user_id, all_products)
        predicted = [str(pid) for pid, _ in recs]
        recommended_items_all.update(predicted[:20])

        for k in k_values:
            results[f"Precision@{k}"].append(precision_at_k(actual_items, predicted, k))
            results[f"Recall@{k}"].append(recall_at_k(actual_items, predicted, k))
            results[f"MAP@{k}"].append(average_precision_at_k(actual_items, predicted, k))
            results[f"NDCG@{k}"].append(ndcg_at_k(actual_items, predicted, k))
            results[f"HitRate@{k}"].append(1.0 if len(set(predicted[:k]) & actual_items) > 0 else 0.0)

    summary = {}
    for metric, values in results.items():
        summary[metric] = round(float(np.mean(values)), 4) if values else 0.0

    coverage = len(recommended_items_all) / float(max(len(all_products), 1))
    summary["Coverage"] = round(coverage * 100.0, 2)
    summary["Diversity"] = round(min(1.0, coverage * 1.2), 3)
    return summary


def run_evaluation():
    try:
        from .train_lightfm import SouqnaHybridRecommender
    except (ImportError, ValueError):
        from train_lightfm import SouqnaHybridRecommender

    raw_path = os.path.join(DATA_DIR, 'interactions_raw.csv')
    interactions_path = os.path.join(DATA_DIR, 'interactions.csv')
    products_path = os.path.join(DATA_DIR, 'products.json')
    features_path = os.path.join(DATA_DIR, 'item_features.npz')
    feature_meta_path = os.path.join(DATA_DIR, 'feature_meta.json')

    if not os.path.exists(products_path):
        raise FileNotFoundError("products.json missing — run build_dataset.py first.")

    with open(products_path, 'r', encoding='utf-8') as f:
        products = json.load(f)
    all_pids = [str(p['id']) for p in products]

    source_path = raw_path if os.path.exists(raw_path) else interactions_path
    df_all = pd.read_csv(source_path)

    train_df, test_df = leak_free_split(df_all, holdout_ratio=0.2)
    if train_df.empty or test_df.empty:
        summary = {
            'status': 'INSUFFICIENT_DATA',
            'trainPairs': len(train_df),
            'testPairs': len(test_df),
            'message': 'Need users with at least 2 distinct product interactions for held-out evaluation.',
        }
        os.makedirs(MODELS_DIR, exist_ok=True)
        with open(os.path.join(MODELS_DIR, 'evaluation_metrics.json'), 'w', encoding='utf-8') as f:
            json.dump(summary, f, indent=2)
        print(f"[evaluate] {summary['message']}")
        return summary

    item_features = sparse.load_npz(features_path) if os.path.exists(features_path) else None
    feature_product_ids = None
    if os.path.exists(feature_meta_path):
        with open(feature_meta_path, 'r', encoding='utf-8') as f:
            feature_product_ids = json.load(f).get('product_ids', [])

    # Train a FRESH model strictly on train_df (zero holdout leakage)
    eval_model = SouqnaHybridRecommender(
        no_components=32,
        loss='warp',
        learning_rate=0.03,
        regularization=0.01,
    )
    eval_model.fit(train_df, item_features, epochs=25, feature_product_ids=feature_product_ids)

    # Popularity baseline strictly from train_df
    pop_scores = train_df.groupby('product_id')['weight'].sum().to_dict()
    pop_ranked = sorted(all_pids, key=lambda pid: (-pop_scores.get(pid, 0.0), pid))
    pop_predict = lambda _uid, _pids: [(pid, pop_scores.get(pid, 0.0)) for pid in pop_ranked]

    print(
        f"[evaluate] Leak-free holdout: train={len(train_df)} pairs, "
        f"test={len(test_df)} pairs across K = [5, 10, 20]..."
    )
    ml_metrics = calculate_metrics(eval_model.predict, test_df, all_pids, [5, 10, 20])
    pop_metrics = calculate_metrics(pop_predict, test_df, all_pids, [5, 10, 20])

    report = {
        **ml_metrics,
        'status': 'EVALUATED_HOLDOUT',
        'trainPairs': len(train_df),
        'testPairs': len(test_df),
        'popularityBaseline': pop_metrics,
        'beatsPopularityNDCG10': ml_metrics['NDCG@10'] > pop_metrics['NDCG@10'],
    }

    print("\n" + "=" * 56)
    print(" SOUQNAA HYBRID MODEL — LEAK-FREE HOLDOUT EVALUATION ")
    print("=" * 56)
    for k in ('Precision@5', 'Recall@5', 'NDCG@5', 'Precision@10', 'Recall@10', 'NDCG@10', 'HitRate@10', 'Coverage'):
        print(f" {k:<18} : ML={ml_metrics[k]:<8} | Popularity={pop_metrics[k]}")
    print(f" Beats Pop NDCG@10  : {report['beatsPopularityNDCG10']}")
    print("=" * 56 + "\n")

    os.makedirs(MODELS_DIR, exist_ok=True)
    meta_path = os.path.join(MODELS_DIR, 'metadata.json')
    if os.path.exists(meta_path):
        with open(meta_path, 'r', encoding='utf-8') as f:
            meta = json.load(f)
        meta['metrics'] = report
        with open(meta_path, 'w', encoding='utf-8') as f:
            json.dump(meta, f, indent=2)

    with open(os.path.join(MODELS_DIR, 'evaluation_metrics.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=2)

    return report


if __name__ == '__main__':
    run_evaluation()
