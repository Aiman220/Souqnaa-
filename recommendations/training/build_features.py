"""
SOUQNAA — Recommendation Training Pipeline
Step 2: build_features.py
Extracts and engineers aligned item metadata features (Arabic/English TF-IDF tokens,
category/brand one-hot, and YER-safe quantile price tiers) for LightFM and Similarity.
"""

import os
import sys
import json
import numpy as np
import pandas as pd
from scipy import sparse
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import OneHotEncoder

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


def _compute_price_tiers(prices: pd.Series) -> pd.Series:
    """Computes currency-agnostic price tiers safe for YER, Decimal strings, and tiny catalogs."""
    numeric_prices = pd.to_numeric(prices, errors='coerce').fillna(0.0).clip(lower=0.0)
    unique_count = int(numeric_prices.nunique())
    if unique_count <= 1:
        return pd.Series(['tier_single'] * len(numeric_prices), index=numeric_prices.index)

    n_bins = min(4, unique_count)
    try:
        buckets = pd.qcut(numeric_prices, q=n_bins, duplicates='drop')
        return buckets.astype(str).fillna('tier_unknown')
    except Exception:
        median = float(numeric_prices.median())
        return pd.Series(
            ['tier_high' if p > median else 'tier_low' for p in numeric_prices],
            index=numeric_prices.index,
        )


def build_features():
    products_path = os.path.join(DATA_DIR, 'products.json')
    if not os.path.exists(products_path):
        try:
            from .build_dataset import build_dataset
        except (ImportError, ValueError):
            from build_dataset import build_dataset
        build_dataset()

    with open(products_path, 'r', encoding='utf-8') as f:
        products = json.load(f)

    if not products:
        raise ValueError("[build_features] Cannot build features from an empty products.json.")

    df_products = pd.DataFrame(products)
    for col in ('nameEn', 'nameAr', 'descriptionEn', 'descriptionAr', 'categoryId', 'brandId', 'storeId'):
        if col not in df_products.columns:
            df_products[col] = ''
    if 'price' not in df_products.columns:
        df_products['price'] = 0.0

    print(f"[build_features] Building features for {len(df_products)} products...")

    # 1. Text feature matrix using TF-IDF (Arabic & English)
    text_corpus = []
    for _, row in df_products.iterrows():
        title_en = str(row.get('nameEn') or '')
        title_ar = str(row.get('nameAr') or '')
        desc_en = str(row.get('descriptionEn') or '')
        desc_ar = str(row.get('descriptionAr') or '')
        text_corpus.append(f"{title_en} {title_ar} {desc_en} {desc_ar}".strip() or 'product')

    try:
        tfidf = TfidfVectorizer(max_features=100, min_df=1, stop_words='english')
        tfidf_matrix = tfidf.fit_transform(text_corpus)
        vocab = list(tfidf.vocabulary_.keys())[:20]
    except ValueError:
        tfidf_matrix = sparse.csr_matrix((len(df_products), 1), dtype=np.float32)
        vocab = []

    # 2. Categorical features: Category, Brand & Store
    cat_brand_data = df_products[['categoryId', 'brandId', 'storeId']].fillna('UNKNOWN').astype(str)
    encoder = OneHotEncoder(sparse_output=True, handle_unknown='ignore')
    cat_brand_matrix = encoder.fit_transform(cat_brand_data)

    # 3. Currency-agnostic quantile price tiers (safe for YER and Decimal strings)
    price_tiers = _compute_price_tiers(df_products['price'])
    price_encoder = OneHotEncoder(sparse_output=True, handle_unknown='ignore')
    price_matrix = price_encoder.fit_transform(pd.DataFrame({'price_tier': price_tiers}))

    # 4. Combine all features horizontally (row i strictly matches df_products.iloc[i]['id'])
    item_features = sparse.hstack([tfidf_matrix, cat_brand_matrix, price_matrix]).tocsr()
    print(f"[build_features] Final item feature matrix shape: {item_features.shape}")

    product_ids = [str(pid) for pid in df_products['id'].tolist()]
    feature_meta = {
        'product_ids': product_ids,
        'feature_dimension': int(item_features.shape[1]),
        'tfidf_vocabulary': vocab,
        'num_products': len(product_ids),
    }

    sparse.save_npz(os.path.join(DATA_DIR, 'item_features.npz'), item_features)
    with open(os.path.join(DATA_DIR, 'feature_meta.json'), 'w', encoding='utf-8') as f:
        json.dump(feature_meta, f, indent=2)

    print(f"[build_features] Saved aligned item features to {os.path.join(DATA_DIR, 'item_features.npz')}")
    return item_features, product_ids


if __name__ == '__main__':
    build_features()
