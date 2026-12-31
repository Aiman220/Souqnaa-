"""
SOUQNAA — Recommendation Training Pipeline
Step 3: train_lightfm.py
Trains the hybrid matrix factorization recommender using user-item interactions
and strictly aligned product metadata features with WARP-style margin loss.
"""

import argparse
import os
import json
import sys
import pickle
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


class SouqnaHybridRecommender:
    """
    Self-hosted pure NumPy/SciPy implementation of LightFM-style Hybrid Matrix Factorization.
    Combines user-item implicit interactions with strictly aligned item feature representations.
    """

    def __init__(self, no_components=32, loss='warp', learning_rate=0.03, regularization=0.01):
        self.no_components = no_components
        self.loss = loss
        self.learning_rate = learning_rate
        self.regularization = regularization

        self.user_embeddings = None
        self.item_embeddings = None
        self.item_feature_embeddings = None
        self.item_feature_vectors = None
        self.user_biases = None
        self.item_biases = None

        self.user_to_idx = {}
        self.idx_to_user = {}
        self.item_to_idx = {}
        self.idx_to_item = {}
        self.product_to_feature_row = {}

    def _build_item_repr(self, item_id, base_item_idx, item_features=None):
        """Returns latent representation combining item ID embedding + aligned feature embedding."""
        repr_vec = (
            np.copy(self.item_embeddings[base_item_idx])
            if base_item_idx is not None and self.item_embeddings is not None
            else np.zeros(self.no_components)
        )
        if item_features is not None and self.item_feature_embeddings is not None:
            feat_row = self.product_to_feature_row.get(str(item_id))
            if feat_row is not None and 0 <= feat_row < item_features.shape[0]:
                row = item_features.getrow(feat_row)
                if len(row.indices) > 0:
                    vals = row.data.astype(np.float64)
                    denom = np.sum(np.abs(vals)) or 1.0
                    feat_vec = (vals @ self.item_feature_embeddings[row.indices]) / denom
                    repr_vec = repr_vec + feat_vec
        return repr_vec

    def fit(self, interactions_df, item_features=None, epochs=25, feature_product_ids=None):
        if interactions_df is None or interactions_df.empty:
            raise ValueError("Cannot train SouqnaHybridRecommender on empty interactions.")

        clean_df = interactions_df.copy()
        clean_df['user_id'] = clean_df['user_id'].astype(str)
        clean_df['product_id'] = clean_df['product_id'].astype(str)
        clean_df['weight'] = pd.to_numeric(clean_df['weight'], errors='coerce').fillna(0.0)
        clean_df = clean_df[clean_df['weight'] > 0].reset_index(drop=True)
        if clean_df.empty:
            raise ValueError("No positive interactions available after filtering.")

        unique_users = clean_df['user_id'].unique().tolist()
        unique_items = clean_df['product_id'].unique().tolist()

        # Align item_features strictly by product_id using feature_product_ids
        self.product_to_feature_row = {}
        if item_features is not None:
            if feature_product_ids is not None:
                self.product_to_feature_row = {
                    str(pid): idx for idx, pid in enumerate(feature_product_ids)
                }
            elif item_features.shape[0] == len(unique_items):
                self.product_to_feature_row = {
                    str(pid): idx for idx, pid in enumerate(unique_items)
                }
            else:
                self.product_to_feature_row = {
                    str(pid): idx for idx, pid in enumerate(unique_items)
                    if idx < item_features.shape[0]
                }

        # Include all featured items in item_to_idx when provided so cold-start items can be scored
        all_known_items = list(dict.fromkeys(
            unique_items + ([str(pid) for pid in feature_product_ids] if feature_product_ids else [])
        ))

        self.user_to_idx = {u: i for i, u in enumerate(unique_users)}
        self.idx_to_user = {i: u for u, i in self.user_to_idx.items()}
        self.item_to_idx = {it: i for i, it in enumerate(all_known_items)}
        self.idx_to_item = {i: it for it, i in self.item_to_idx.items()}

        num_users = len(unique_users)
        num_items = len(all_known_items)
        num_features = item_features.shape[1] if item_features is not None else 0

        print(
            f"[HybridRecommender] Initializing latent factors: {num_users} users, "
            f"{num_items} items, {num_features} features, rank={self.no_components}"
        )

        np.random.seed(42)
        scale = 1.0 / np.sqrt(self.no_components)
        self.user_embeddings = np.random.normal(0, scale, (num_users, self.no_components))
        self.item_embeddings = np.random.normal(0, scale, (num_items, self.no_components))
        self.user_biases = np.zeros(num_users)
        self.item_biases = np.zeros(num_items)

        if item_features is not None and num_features > 0:
            self.item_feature_embeddings = np.random.normal(0, scale, (num_features, self.no_components))
            # Store compact sparse feature matrix for cold-start inference
            self.item_feature_vectors = item_features.tocsr()
        else:
            self.item_feature_embeddings = None
            self.item_feature_vectors = None

        user_indices = [self.user_to_idx[u] for u in clean_df['user_id']]
        item_ids = clean_df['product_id'].tolist()
        item_indices = [self.item_to_idx[it] for it in item_ids]
        weights = clean_df['weight'].values

        num_samples = len(user_indices)
        if num_items < 2:
            print("[HybridRecommender] Single item in training data; skipping pairwise WARP updates.")
            return

        for epoch in range(epochs):
            total_loss = 0.0
            indices = np.random.permutation(num_samples)

            for idx in indices:
                u_idx = user_indices[idx]
                pos_item_idx = item_indices[idx]
                pos_pid = item_ids[idx]
                w = min(float(weights[idx]), 5.0)

                neg_item_idx = int(np.random.randint(0, num_items))
                while neg_item_idx == pos_item_idx:
                    neg_item_idx = int(np.random.randint(0, num_items))
                neg_pid = self.idx_to_item[neg_item_idx]

                pos_repr = self._build_item_repr(pos_pid, pos_item_idx, self.item_feature_vectors)
                neg_repr = self._build_item_repr(neg_pid, neg_item_idx, self.item_feature_vectors)

                # Snapshot user embedding BEFORE mutating so item gradients use consistent state
                u_emb_prev = self.user_embeddings[u_idx].copy()

                pos_score = (
                    np.dot(u_emb_prev, pos_repr)
                    + self.user_biases[u_idx]
                    + self.item_biases[pos_item_idx]
                )
                neg_score = (
                    np.dot(u_emb_prev, neg_repr)
                    + self.user_biases[u_idx]
                    + self.item_biases[neg_item_idx]
                )

                diff = pos_score - neg_score
                if diff < 1.0:
                    loss = (1.0 - diff) * (w / 2.0)
                    total_loss += loss

                    grad = self.learning_rate * (w / 2.0)
                    reg_decay = self.learning_rate * self.regularization

                    self.user_embeddings[u_idx] += (
                        grad * (pos_repr - neg_repr) - reg_decay * u_emb_prev
                    )
                    self.item_embeddings[pos_item_idx] += (
                        grad * u_emb_prev - reg_decay * self.item_embeddings[pos_item_idx]
                    )
                    self.item_embeddings[neg_item_idx] -= (
                        grad * u_emb_prev + reg_decay * self.item_embeddings[neg_item_idx]
                    )

                    # Update aligned item feature embeddings too
                    if self.item_feature_embeddings is not None and self.item_feature_vectors is not None:
                        pos_feat_row = self.product_to_feature_row.get(pos_pid)
                        if pos_feat_row is not None and 0 <= pos_feat_row < self.item_feature_vectors.shape[0]:
                            pr = self.item_feature_vectors.getrow(pos_feat_row)
                            if len(pr.indices) > 0:
                                denom = float(np.sum(np.abs(pr.data))) or 1.0
                                for fi, fv in zip(pr.indices, pr.data):
                                    self.item_feature_embeddings[fi] += (
                                        grad * (float(fv) / denom) * u_emb_prev
                                        - reg_decay * self.item_feature_embeddings[fi]
                                    )
                        neg_feat_row = self.product_to_feature_row.get(neg_pid)
                        if neg_feat_row is not None and 0 <= neg_feat_row < self.item_feature_vectors.shape[0]:
                            nr = self.item_feature_vectors.getrow(neg_feat_row)
                            if len(nr.indices) > 0:
                                denom = float(np.sum(np.abs(nr.data))) or 1.0
                                for fi, fv in zip(nr.indices, nr.data):
                                    self.item_feature_embeddings[fi] -= (
                                        grad * (float(fv) / denom) * u_emb_prev
                                        + reg_decay * self.item_feature_embeddings[fi]
                                    )

                    self.user_biases[u_idx] += grad * 0.1
                    self.item_biases[pos_item_idx] += grad * 0.1
                    self.item_biases[neg_item_idx] -= grad * 0.1

            if (epoch + 1) % 5 == 0 or epoch == epochs - 1:
                avg_loss = total_loss / max(num_samples, 1)
                print(f"[HybridRecommender] Epoch {epoch + 1}/{epochs} - WARP Margin Loss: {avg_loss:.4f}")

    def predict(self, user_id, product_ids=None):
        """Predict ranking scores for a user across products (supports cold-start users and items)."""
        if (
            self.user_embeddings is None
            or self.item_embeddings is None
            or self.item_biases is None
            or self.user_biases is None
        ):
            return []

        user_id = str(user_id)
        target_items = [str(p) for p in product_ids] if product_ids else list(self.idx_to_item.values())

        if user_id not in self.user_to_idx:
            # Cold-start user: rank known items by learned item bias (descending)
            scores = [
                (pid, float(self.item_biases[self.item_to_idx[pid]]))
                for pid in target_items
                if pid in self.item_to_idx
            ]
            scores.sort(key=lambda x: x[1], reverse=True)
            return scores

        u_idx = self.user_to_idx[user_id]
        u_emb = self.user_embeddings[u_idx]
        u_bias = self.user_biases[u_idx]

        scores = []
        for pid in target_items:
            i_idx = self.item_to_idx.get(pid)
            feat_row = self.product_to_feature_row.get(pid)
            if i_idx is None and feat_row is None:
                scores.append((pid, 0.0))
                continue
            item_repr = self._build_item_repr(pid, i_idx, self.item_feature_vectors)
            i_bias = self.item_biases[i_idx] if i_idx is not None else 0.0
            score = float(np.dot(u_emb, item_repr) + u_bias + i_bias)
            scores.append((pid, score))

        scores.sort(key=lambda x: x[1], reverse=True)
        return scores


def train_lightfm(model_version: str = "model_v1", epochs: int = 25, output_dir: str | None = None):
    interactions_path = os.path.join(DATA_DIR, 'interactions.csv')
    features_path = os.path.join(DATA_DIR, 'item_features.npz')
    feature_meta_path = os.path.join(DATA_DIR, 'feature_meta.json')

    if not os.path.exists(interactions_path):
        try:
            from .build_dataset import build_dataset
        except (ImportError, ValueError):
            from build_dataset import build_dataset
        build_dataset()

    if not os.path.exists(features_path) or not os.path.exists(feature_meta_path):
        try:
            from .build_features import build_features
        except (ImportError, ValueError):
            from build_features import build_features
        build_features()

    df_interactions = pd.read_csv(interactions_path)
    item_features = sparse.load_npz(features_path)
    with open(feature_meta_path, 'r', encoding='utf-8') as f:
        feature_meta = json.load(f)
    feature_product_ids = feature_meta.get('product_ids', [])

    if df_interactions.empty:
        raise RuntimeError(
            "[train_lightfm] interactions.csv is empty — collect real behavioral events before training."
        )

    print(f"[train_lightfm] Starting training on {len(df_interactions)} positive interactions...")

    model = SouqnaHybridRecommender(
        no_components=32,
        loss='warp',
        learning_rate=0.03,
        regularization=0.01,
    )
    model.fit(
        df_interactions,
        item_features,
        epochs=epochs,
        feature_product_ids=feature_product_ids,
    )

    target_dir = output_dir or MODELS_DIR
    os.makedirs(target_dir, exist_ok=True)
    artifact_path = os.path.join(target_dir, f"{model_version}.pkl")

    with open(artifact_path, 'wb') as f:
        pickle.dump(model, f)

    dataset_meta_path = os.path.join(DATA_DIR, 'dataset_meta.json')
    dataset_source = 'unknown'
    if os.path.exists(dataset_meta_path):
        with open(dataset_meta_path, 'r', encoding='utf-8') as f:
            dataset_source = json.load(f).get('source', 'unknown')

    meta = {
        'modelVersion': model_version,
        'algorithm': 'LIGHTFM_WARP_HYBRID',
        'dataSource': dataset_source,
        'trainedAt': pd.Timestamp.now().isoformat(),
        'num_users': len(model.user_to_idx),
        'num_items': len(model.item_to_idx),
        'aligned_features': len(model.product_to_feature_row),
        'parameters': {
            'no_components': 32,
            'loss': 'warp',
            'learning_rate': 0.03,
            'regularization': 0.01,
            'epochs': epochs,
        },
    }
    with open(os.path.join(target_dir, 'metadata.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, indent=2)

    print(f"[train_lightfm] Exported {model_version} (source={dataset_source}) to {artifact_path}")
    return model, meta


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Train SOUQNA hybrid recommender.')
    parser.add_argument('--version', default='model_v1')
    parser.add_argument('--epochs', type=int, default=25)
    args = parser.parse_args()
    # Import via module name so pickle stores 'train_lightfm.SouqnaHybridRecommender'
    # instead of '__main__.SouqnaHybridRecommender' (ensures FastAPI unpickles cleanly).
    from train_lightfm import train_lightfm as run_train
    run_train(model_version=args.version, epochs=args.epochs)
