"""
SOUQNAA — Recommendation Training Pipeline
Step 1: build_dataset.py
Extracts real marketplace interactions, orders, and eligible product catalog metadata
from PostgreSQL, applies event weighting and half-life time decay, and prepares
both aggregated and raw timestamped interaction files for leak-free evaluation.
"""

import argparse
import os
import re
import sys
import json
import math
from datetime import datetime, timezone
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
import pandas as pd
import numpy as np
import psycopg2
from psycopg2.extras import RealDictCursor
from dotenv import load_dotenv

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

env_path = os.path.join(OUTPUT_DIR, '../../.env')
if os.path.exists(env_path):
    load_dotenv(env_path)
else:
    load_dotenv()

DEFAULT_WEIGHTS = {
    'PURCHASE': 10.0,
    'ORDER_COMPLETED': 10.0,
    'ADD_TO_CART': 7.0,
    'REMOVE_FROM_CART': -2.0,
    'ADD_TO_WISHLIST': 6.0,
    'REMOVE_FROM_WISHLIST': -1.0,
    'PRODUCT_CLICK': 3.0,
    'PRODUCT_VIEW': 2.0,
    'SEARCH_RESULT_CLICK': 2.0,
    'PRODUCT_SHARE': 2.0,
    'PRODUCT_REVIEW': 2.0,
    'PRODUCT_RATING': 2.0,
    'CATEGORY_VIEW': 1.0,
    'SELLER_VIEW': 1.0,
    'FOLLOW_SELLER': 3.0,
    'UNFOLLOW_SELLER': -1.0,
    'COUPON_USED': 4.0,
    'FLASH_SALE_CLICK': 3.0,
    'CAMPAIGN_CLICK': 3.0,
}

HALF_LIFE_DAYS = {
    'PRODUCT_VIEW': 7.0,
    'PRODUCT_CLICK': 7.0,
    'ADD_TO_CART': 14.0,
    'REMOVE_FROM_CART': 14.0,
    'ADD_TO_WISHLIST': 14.0,
    'REMOVE_FROM_WISHLIST': 14.0,
    'PURCHASE': 30.0,
    'ORDER_COMPLETED': 30.0,
    'DEFAULT': 14.0,
}

GENERIC_GUEST_SESSIONS = {
    'guest',
    'anonymous_session',
    'customer_session',
    'unknown_session',
    'authenticated_session',
}


PRISMA_ONLY_QUERY_PARAMS = {
    'schema',
    'connection_limit',
    'pool_timeout',
    'pgbouncer',
    'socket_timeout',
    'statement_cache_size',
}


def parse_database_url(raw_url: str | None):
    """
    Parses a Prisma-style DATABASE_URL for psycopg2:
    - Extracts ?schema=<name> (defaults to 'public', NOT 'souqna')
    - Validates schema name strictly to prevent SQL injection
    - Strips Prisma-only query params (schema, connection_limit, pool_timeout, pgbouncer, etc.)
      while preserving valid libpq params such as 'sslmode'
    """
    if not raw_url:
        raise ValueError("DATABASE_URL is not configured.")

    parsed = urlparse(raw_url)
    params = parse_qsl(parsed.query, keep_blank_values=True)
    schema = 'public'
    pg_params = []
    for k, v in params:
        if k == 'schema' and v:
            schema = v
        elif k in PRISMA_ONLY_QUERY_PARAMS:
            continue
        else:
            pg_params.append((k, v))

    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', schema):
        raise ValueError(f"Invalid PostgreSQL schema identifier: {schema!r}")

    clean_query = urlencode(pg_params)
    clean_url = urlunparse(parsed._replace(query=clean_query))
    return clean_url, schema


def get_time_decay(event_time, event_type, now):
    if not event_time:
        return 1.0
    if isinstance(event_time, str):
        event_time = datetime.fromisoformat(event_time.replace('Z', '+00:00'))
    if event_time.tzinfo is None:
        event_time = event_time.replace(tzinfo=timezone.utc)

    age_days = max(0.0, (now - event_time).total_seconds() / 86400.0)
    hl = HALF_LIFE_DAYS.get(event_type, HALF_LIFE_DAYS['DEFAULT'])
    return math.pow(0.5, age_days / hl)


def is_synthetic_product_list(products) -> bool:
    """Detects synthetic bootstrap product IDs like 'prod_001'."""
    if not products:
        return False
    synthetic_count = sum(
        1 for p in products
        if isinstance(p, dict) and re.match(r'^prod_\d{3,}$', str(p.get('id', '')))
    )
    return synthetic_count >= max(1, int(len(products) * 0.5))


def generate_synthetic_data():
    """Generates deterministic bootstrap data ONLY when explicitly requested."""
    print("[build_dataset] WARNING: Generating EXPLICIT synthetic bootstrap data (dev/test only)...")
    categories = ['cat_electronics', 'cat_fashion', 'cat_home', 'cat_beauty', 'cat_sports']
    brands = ['brand_apple', 'brand_samsung', 'brand_nike', 'brand_sony', 'brand_zara']
    sellers = ['seller_tech_hub', 'seller_fashion_world', 'seller_yemen_store']

    products = []
    for i in range(1, 51):
        p_id = f"prod_{i:03d}"
        cat_id = categories[i % len(categories)]
        brand_id = brands[i % len(brands)]
        seller_id = sellers[i % len(sellers)]
        price = 5000.0 + (i * 2500.0) % 150000.0
        products.append({
            'id': p_id,
            'nameEn': f"Product {i} Premium Quality",
            'nameAr': f"منتج {i} عالي الجودة",
            'descriptionEn': f"High performance genuine marketplace product {i}",
            'descriptionAr': f"منتج أصلي عالي الأداء والمواصفات {i}",
            'categoryId': cat_id,
            'brandId': brand_id,
            'storeId': seller_id,
            'price': price,
            'rating': 4.0 + (i % 10) * 0.1,
            'reviewCount': 10 + i * 3,
            'soldCount': 20 + i * 5,
            'createdAt': datetime.now(timezone.utc).isoformat()
        })

    events = []
    event_types = ['PRODUCT_VIEW', 'PRODUCT_CLICK', 'ADD_TO_CART', 'ADD_TO_WISHLIST', 'PURCHASE']
    np.random.seed(42)
    for u in range(1, 31):
        u_id = f"user_{u:03d}"
        preferred_cat = categories[u % len(categories)]
        user_prods = [p['id'] for p in products if p['categoryId'] == preferred_cat]
        other_prods = [p['id'] for p in products if p['categoryId'] != preferred_cat]

        for _ in range(15):
            pid = np.random.choice(user_prods if np.random.rand() < 0.7 else other_prods)
            etype = str(np.random.choice(event_types, p=[0.4, 0.25, 0.15, 0.1, 0.1]))
            events.append({
                'id': f"evt_{len(events)}",
                'userId': u_id,
                'sessionId': f"sess_{u:03d}",
                'eventType': etype,
                'productId': pid,
                'timestamp': datetime.now(timezone.utc).isoformat()
            })

    return products, events


def fetch_data_from_db():
    raw_db_url = os.getenv("REC_DATABASE_URL") or os.getenv("DATABASE_URL")
    db_url, schema = parse_database_url(raw_db_url)
    print(f"[build_dataset] Connecting to PostgreSQL (schema={schema})...")

    conn = None
    try:
        conn = psycopg2.connect(db_url)
        cursor = conn.cursor(cursor_factory=RealDictCursor)

        # 1. Fetch active, non-suspended, in-stock products from active stores only
        cursor.execute(f"""
            SELECT p.id, p."nameEn", p."nameAr", p."descriptionEn", p."descriptionAr",
                   p."categoryId", p."brandId", p."storeId", p.price, p.rating,
                   p."reviewCount", p."soldCount", p."createdAt"
            FROM "{schema}"."Product" p
            INNER JOIN "{schema}"."Store" s ON s.id = p."storeId" AND s."isActive" = true
            LEFT JOIN "{schema}"."Inventory" inv ON inv."productId" = p.id
            WHERE p."isActive" = true
              AND p."isSuspended" = false
              AND (
                COALESCE(inv.quantity - COALESCE(inv.reserved, 0), 0) > 0
                OR EXISTS (
                  SELECT 1 FROM "{schema}"."ProductVariant" pv
                  WHERE pv."productId" = p.id AND pv."stockQuantity" > 0
                )
              )
            ORDER BY p."createdAt" DESC
        """)
        products = [dict(r) for r in cursor.fetchall()]
        print(f"[build_dataset] Fetched {len(products)} eligible products from DB.")

        # 2. Fetch real behavioral events (joined to eligible products)
        cursor.execute(f"""
            SELECT e."id", e."userId", e."sessionId", e."eventType"::text AS "eventType",
                   e."productId", e."categoryId", e."sellerId", e."timestamp"
            FROM "{schema}"."RecommendationEvent" e
            WHERE e."productId" IS NOT NULL
            ORDER BY e."timestamp" DESC
            LIMIT 100000
        """)
        events = [dict(r) for r in cursor.fetchall()]
        print(f"[build_dataset] Fetched {len(events)} real events from DB.")

        return products, events
    finally:
        if conn:
            conn.close()


def build_dataset(allow_synthetic: bool = False):
    env_allow = os.getenv("ALLOW_SYNTHETIC_REC_DATA", "").lower() == "true"
    use_synthetic_ok = allow_synthetic or env_allow

    try:
        products, events = fetch_data_from_db()
    except Exception as e:
        if not use_synthetic_ok:
            raise RuntimeError(
                f"[build_dataset] Failed to load real PostgreSQL data: {e}. "
                "Refusing to silently fall back to synthetic data. "
                "Pass --allow-synthetic only for isolated dev/tests."
            ) from e
        print(f"[build_dataset] DB fetch failed ({e}). Falling back due to --allow-synthetic.")
        products, events = generate_synthetic_data()

    if not products:
        if not use_synthetic_ok:
            raise RuntimeError(
                "[build_dataset] Real catalog returned 0 eligible products. "
                "Refusing to generate synthetic data."
            )
        products, events = generate_synthetic_data()

    eligible_product_ids = {str(p['id']) for p in products}
    now = datetime.now(timezone.utc)

    records = []
    for evt in events:
        pid = str(evt.get('productId') or '')
        if not pid or pid not in eligible_product_ids:
            continue

        raw_user_id = evt.get('userId')
        raw_session_id = str(evt.get('sessionId') or '').strip()
        if raw_user_id:
            uid = str(raw_user_id)
        elif raw_session_id and raw_session_id not in GENERIC_GUEST_SESSIONS:
            uid = f"sess:{raw_session_id}"
        else:
            # Skip unattributed generic guest sessions so unrelated users never merge into one vector
            continue

        etype = str(evt.get('eventType') or '')
        ts = evt.get('timestamp')

        base_weight = DEFAULT_WEIGHTS.get(etype, 1.0)
        decay = get_time_decay(ts, etype, now)
        final_weight = base_weight * decay

        records.append({
            'user_id': uid,
            'product_id': pid,
            'event_type': etype,
            'weight': round(float(final_weight), 6),
            'timestamp': str(ts)
        })

    df_raw = pd.DataFrame(records, columns=['user_id', 'product_id', 'event_type', 'weight', 'timestamp'])
    if not df_raw.empty:
        df_aggregated = (
            df_raw.groupby(['user_id', 'product_id'], as_index=False)['weight']
            .sum()
        )
        # Keep only positive net affinity pairs for implicit ranking
        df_aggregated = df_aggregated[df_aggregated['weight'] > 0].reset_index(drop=True)
    else:
        df_aggregated = pd.DataFrame(columns=['user_id', 'product_id', 'weight'])

    data_dir = os.path.join(OUTPUT_DIR, '../data')
    os.makedirs(data_dir, exist_ok=True)
    raw_path = os.path.join(data_dir, 'interactions_raw.csv')
    interactions_path = os.path.join(data_dir, 'interactions.csv')
    products_path = os.path.join(data_dir, 'products.json')
    meta_path = os.path.join(data_dir, 'dataset_meta.json')

    df_raw.to_csv(raw_path, index=False)
    df_aggregated.to_csv(interactions_path, index=False)
    with open(products_path, 'w', encoding='utf-8') as f:
        json.dump(products, f, ensure_ascii=False, indent=2, default=str)

    dataset_meta = {
        'generatedAt': now.isoformat(),
        'source': 'synthetic' if is_synthetic_product_list(products) else 'postgresql',
        'eligibleProducts': len(products),
        'rawEvents': len(df_raw),
        'positiveUserItemPairs': len(df_aggregated),
        'uniqueUsers': int(df_aggregated['user_id'].nunique()) if not df_aggregated.empty else 0,
        'uniqueItems': int(df_aggregated['product_id'].nunique()) if not df_aggregated.empty else 0,
    }
    with open(meta_path, 'w', encoding='utf-8') as f:
        json.dump(dataset_meta, f, indent=2)

    print(
        f"[build_dataset] Saved {len(df_aggregated)} positive pairs "
        f"({len(df_raw)} raw events, {len(products)} eligible products, source={dataset_meta['source']})."
    )
    return df_aggregated, pd.DataFrame(products)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Extract real SOUQNA recommendation dataset.')
    parser.add_argument('--allow-synthetic', action='store_true', help='Allow synthetic fallback for dev/tests only.')
    args = parser.parse_args()
    build_dataset(allow_synthetic=args.allow_synthetic)
