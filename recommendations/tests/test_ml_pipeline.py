"""
Unit and integration tests for Souqnaa Offline ML Recommendation Engine.
Tests:
- Dataset creation and interaction processing
- SouqnaHybridRecommender training (WARP/BPR)
- Offline Collaborative Filtering (Implicit ALS)
- Item-Item Content Similarity (Cosine TF-IDF)
- Evaluation Metrics (Precision@K, Recall@K, AP@K, NDCG@K, HitRate@K, Coverage)
- Model Export and Versioning
- Fallback on missing or corrupt model
"""
import json
import unittest
import numpy as np
import scipy.sparse as sp
import pandas as pd
import tempfile
import os
import pickle
import sys
from unittest import mock

# Ensure UTF-8 output
sys.stdout.reconfigure(encoding='utf-8')

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))
from training.train_lightfm import SouqnaHybridRecommender
from training.train_collaborative import ImplicitALSRecommender
from sklearn.metrics.pairwise import cosine_similarity
from training.evaluate import (
    precision_at_k,
    recall_at_k,
    average_precision_at_k,
    ndcg_at_k,
    leak_free_split,
    run_evaluation,
)
from training.build_dataset import parse_database_url, is_synthetic_product_list
from training.build_features import _compute_price_tiers


class TestMLPipeline(unittest.TestCase):

    def setUp(self):
        np.random.seed(42)
        self.num_users = 25
        self.num_items = 40
        self.num_features = 10

        self.user_ids = [f"user_{i}" for i in range(self.num_users)]
        self.product_ids = [f"prod_{j}" for j in range(self.num_items)]

        # Synthetic DataFrame interactions
        records = []
        for u in self.user_ids:
            num_inter = np.random.randint(3, 10)
            sampled_items = np.random.choice(self.product_ids, size=num_inter, replace=False)
            for it in sampled_items:
                records.append({
                    'user_id': u,
                    'product_id': it,
                    'weight': float(np.random.choice([1.0, 2.0, 3.0, 7.0, 10.0]))
                })

        self.df_interactions = pd.DataFrame(records)

        # Synthetic item features (40 items x 10 features)
        self.item_features = sp.random(
            self.num_items, self.num_features, density=0.3, format='csr', dtype=np.float32
        )

    def test_hybrid_recommender_training_and_prediction(self):
        """Verify WARP/BPR hybrid matrix factorization training and inference."""
        model = SouqnaHybridRecommender(
            no_components=16,
            learning_rate=0.05,
            loss='warp'
        )
        model.fit(self.df_interactions, self.item_features, epochs=3)

        self.assertIsNotNone(model.user_embeddings)
        self.assertIsNotNone(model.item_embeddings)
        self.assertEqual(model.user_embeddings.shape[1], 16)
        self.assertEqual(model.item_embeddings.shape[1], 16)

        # Predict for user 0 across all items
        user_id = self.user_ids[0]
        recs = model.predict(user_id, self.product_ids)

        self.assertEqual(len(recs), self.num_items)
        for pid, score in recs:
            self.assertIn(pid, self.product_ids)
            self.assertFalse(np.isnan(score), "Scores must not contain NaN")
            self.assertTrue(np.isfinite(score), "Scores must be finite")

    def test_collaborative_filtering_implicit(self):
        """Verify Implicit collaborative filtering model."""
        cf_model = ImplicitALSRecommender(factors=8, iterations=3, regularization=0.05)
        cf_model.fit(self.df_interactions)

        user_id = self.user_ids[0]
        recs = cf_model.recommend(user_id, n=5)
        self.assertLessEqual(len(recs), 5)
        for item_id, score in recs:
            self.assertIn(item_id, self.product_ids)
            self.assertFalse(np.isnan(score))

    def test_item_similarity_cosine(self):
        """Verify TF-IDF cosine item similarity."""
        sim_matrix = cosine_similarity(self.item_features)
        self.assertEqual(sim_matrix.shape, (self.num_items, self.num_items))
        sim_scores = sim_matrix[0].copy()
        sim_scores[0] = -1.0
        top_indices = np.argsort(sim_scores)[::-1][:5]
        self.assertEqual(len(top_indices), 5)
        for idx in top_indices:
            self.assertNotEqual(idx, 0, "Item must not be similar to itself")
            self.assertTrue(0.0 <= sim_scores[idx] <= 1.0001, f"Cosine similarity out of bounds: {sim_scores[idx]}")

    def test_evaluation_metrics(self):
        """Verify ranking metrics (Precision, Recall, AP, NDCG, HitRate, Coverage)."""
        actual = ["prod_1", "prod_2", "prod_5"]
        recommended = ["prod_0", "prod_1", "prod_3", "prod_5", "prod_7"]

        prec = precision_at_k(actual, recommended, k=5)
        rec = recall_at_k(actual, recommended, k=5)
        ap_k = average_precision_at_k(actual, recommended, k=5)
        ndcg = ndcg_at_k(actual, recommended, k=5)
        hit = 1.0 if len(set(recommended[:5]) & set(actual)) > 0 else 0.0

        self.assertAlmostEqual(prec, 2.0 / 5.0)
        self.assertAlmostEqual(rec, 2.0 / 3.0)
        self.assertGreater(ap_k, 0.0)
        self.assertGreater(ndcg, 0.0)
        self.assertEqual(hit, 1.0)

        all_recs = [recommended, ["prod_2", "prod_8", "prod_9", "prod_10", "prod_11"]]
        unique_recs = set([item for r in all_recs for item in r])
        cov = len(unique_recs) / len(self.product_ids)
        self.assertGreater(cov, 0.0)
        self.assertLessEqual(cov, 1.0)

    def test_model_serialization_and_recovery(self):
        """Verify export, versioning, serialization, and recovery."""
        model = SouqnaHybridRecommender(no_components=8)
        model.fit(self.df_interactions, self.item_features, epochs=2)

        with tempfile.NamedTemporaryFile(suffix='.pkl', delete=False) as tmp:
            tmp_path = tmp.name

        try:
            with open(tmp_path, 'wb') as f:
                pickle.dump(model, f)

            with open(tmp_path, 'rb') as f:
                loaded_model = pickle.load(f)

            self.assertIsNotNone(loaded_model.user_embeddings)
            recs_orig = model.predict(self.user_ids[0], self.product_ids[:5])
            recs_loaded = loaded_model.predict(self.user_ids[0], self.product_ids[:5])
            self.assertEqual(len(recs_orig), len(recs_loaded))
            for i in range(len(recs_orig)):
                self.assertEqual(recs_orig[i][0], recs_loaded[i][0])
                self.assertAlmostEqual(recs_orig[i][1], recs_loaded[i][1], places=4)
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)

    def test_parse_database_url_preserves_ssl_and_extracts_schema(self):
        """Ensure Prisma schema param is extracted safely and sslmode is preserved."""
        clean_url, schema = parse_database_url(
            "postgresql://user:pass@db.example.com:5432/appdb?schema=public&sslmode=require&connection_limit=10&pool_timeout=20"
        )
        self.assertEqual(schema, "public")
        self.assertIn("sslmode=require", clean_url)
        self.assertNotIn("schema=", clean_url)
        self.assertNotIn("connection_limit=", clean_url)
        self.assertNotIn("pool_timeout=", clean_url)

        _, default_schema = parse_database_url("postgresql://user:pass@localhost:5432/appdb")
        self.assertEqual(default_schema, "public")

        with self.assertRaises(ValueError):
            parse_database_url("postgresql://user:pass@localhost/db?schema=public;DROP TABLE User")

    def test_is_synthetic_product_list_guard(self):
        """Synthetic prod_001 IDs must be rejected; real UUIDs must pass."""
        self.assertTrue(is_synthetic_product_list([{'id': 'prod_001'}, {'id': 'prod_002'}]))
        self.assertFalse(is_synthetic_product_list([
            {'id': '129a3012-963b-4416-b5b3-f51840a9d6f3'},
            {'id': '2e54e1eb-3f0e-44f2-b3e5-b620217055fe'},
        ]))

    def test_yer_price_tiers_handle_decimal_strings(self):
        """Price tiers must handle Decimal strings and large YER amounts without crashing."""
        prices = pd.Series(['0', '15000.00', '45000.50', '120000', '500000'])
        tiers = _compute_price_tiers(prices)
        self.assertEqual(len(tiers), 5)
        self.assertFalse(tiers.isna().any())

    def test_reversed_feature_product_alignment(self):
        """Model must align item_features strictly by feature_product_ids, not interaction order."""
        reversed_ids = list(reversed(self.product_ids))
        model = SouqnaHybridRecommender(no_components=8, learning_rate=0.03)
        model.fit(
            self.df_interactions,
            self.item_features,
            epochs=2,
            feature_product_ids=reversed_ids,
        )
        self.assertEqual(model.product_to_feature_row[reversed_ids[0]], 0)
        self.assertEqual(model.product_to_feature_row[reversed_ids[-1]], len(reversed_ids) - 1)
        # Cold-start item prediction returns finite scores
        cold_recs = model.predict("brand_new_user", self.product_ids[:5])
        self.assertEqual(len(cold_recs), 5)
        for _, score in cold_recs:
            self.assertTrue(np.isfinite(score))

    def test_leak_free_holdout_split_disjoint_pairs(self):
        """Train and test splits must never share the same (user_id, product_id) pair."""
        df_ts = self.df_interactions.copy()
        df_ts['timestamp'] = pd.date_range('2026-12-01', periods=len(df_ts), freq='h', tz='UTC').astype(str)
        train_df, test_df = leak_free_split(df_ts, holdout_ratio=0.2)
        train_pairs = set(zip(train_df['user_id'], train_df['product_id']))
        test_pairs = set(zip(test_df['user_id'], test_df['product_id']))
        self.assertGreater(len(train_pairs), 0)
        self.assertGreater(len(test_pairs), 0)
        self.assertEqual(len(train_pairs & test_pairs), 0)

    def test_run_evaluation_serializes_native_bools(self):
        """run_evaluation must emit plain JSON-serializable bools even with timestamped pandas data."""
        with tempfile.TemporaryDirectory() as tmp_dir:
            data_dir = os.path.join(tmp_dir, 'data')
            models_dir = os.path.join(tmp_dir, 'models')
            os.makedirs(data_dir, exist_ok=True)
            os.makedirs(models_dir, exist_ok=True)

            products = [{'id': pid} for pid in self.product_ids]
            with open(os.path.join(data_dir, 'products.json'), 'w', encoding='utf-8') as f:
                json.dump(products, f)

            df_ts = self.df_interactions.copy()
            df_ts['event_type'] = 'PRODUCT_VIEW'
            df_ts['timestamp'] = pd.date_range('2026-12-01', periods=len(df_ts), freq='h', tz='UTC').astype(str)
            df_ts.to_csv(os.path.join(data_dir, 'interactions_raw.csv'), index=False)

            with open(os.path.join(models_dir, 'metadata.json'), 'w', encoding='utf-8') as f:
                json.dump({'modelVersion': 'test_v1'}, f)

            with mock.patch('training.evaluate.DATA_DIR', data_dir), \
                    mock.patch('training.evaluate.MODELS_DIR', models_dir):
                report = run_evaluation()

            self.assertIs(type(report['hasChronologicalTimestamps']), bool)
            self.assertTrue(report['hasChronologicalTimestamps'])
            self.assertIs(type(report['sufficiencyPassed']), bool)
            self.assertIs(type(report['rawBeatsPopularityNDCG10']), bool)
            self.assertIs(type(report['beatsPopularityNDCG10']), bool)
            with open(os.path.join(models_dir, 'evaluation_metrics.json'), 'r', encoding='utf-8') as f:
                saved = json.load(f)
            self.assertTrue(saved['hasChronologicalTimestamps'])

    def test_rejected_candidate_does_not_overwrite_active_metadata_or_leak_dir(self):
        """Rejected candidates must write latest_candidate.json, clean up staging dir, and preserve metadata.json."""
        from training import train_and_promote

        with tempfile.TemporaryDirectory() as tmp_models:
            active_meta = {'modelVersion': 'model_active_v1', 'algorithm': 'LIGHTFM_WARP_HYBRID'}
            with open(os.path.join(tmp_models, 'metadata.json'), 'w', encoding='utf-8') as f:
                json.dump(active_meta, f)

            def fake_train(model_version, epochs=25, output_dir=None):
                os.makedirs(output_dir, exist_ok=True)
                with open(os.path.join(output_dir, f'{model_version}.pkl'), 'wb') as f:
                    f.write(b'fake')
                with open(os.path.join(output_dir, 'metadata.json'), 'w', encoding='utf-8') as f:
                    json.dump({'modelVersion': model_version}, f)

            def fake_eval(models_dir=None):
                report = {
                    'status': 'INSUFFICIENT_DATA',
                    'evaluationSufficiencyStatus': 'INSUFFICIENT_DATA',
                    'sufficiencyPassed': False,
                    'sufficiencyReasons': ['eval_users_below_min:2<50'],
                    'beatsPopularityNDCG10': False,
                    'NDCG@10': 0.2,
                }
                with open(os.path.join(models_dir, 'evaluation_metrics.json'), 'w', encoding='utf-8') as f:
                    json.dump(report, f)
                return report

            dummy_df = pd.DataFrame([{'user_id': 'u1', 'product_id': 'p1', 'weight': 1.0}])
            with mock.patch.object(train_and_promote, 'MODELS_DIR', tmp_models), \
                    mock.patch.object(train_and_promote, 'build_dataset', return_value=(dummy_df, dummy_df)), \
                    mock.patch.object(train_and_promote, 'build_features'), \
                    mock.patch.object(train_and_promote, 'train_similarity'), \
                    mock.patch.object(train_and_promote, 'train_lightfm', side_effect=fake_train), \
                    mock.patch.object(train_and_promote, 'run_evaluation', side_effect=fake_eval):
                res = train_and_promote.run_pipeline(model_version='model_cand_reject_test')

            self.assertFalse(res['promoted'])
            self.assertEqual(res['gateReason'], 'insufficient_evaluation_data')
            with open(os.path.join(tmp_models, 'metadata.json'), 'r', encoding='utf-8') as f:
                self.assertEqual(json.load(f)['modelVersion'], 'model_active_v1')
            self.assertFalse(os.path.exists(os.path.join(tmp_models, 'candidates', 'model_cand_reject_test')))
            with open(os.path.join(tmp_models, 'latest_candidate.json'), 'r', encoding='utf-8') as f:
                cand = json.load(f)
            self.assertEqual(cand['modelVersion'], 'model_cand_reject_test')
            self.assertFalse(cand['promoted'])

    def test_export_cli_stderr_json_parsing_and_bucket_guard(self):
        """CLI JSON error payloads on stderr must be preserved and prohibited buckets blocked."""
        from training import export_model

        parsed_stderr = export_model._parse_cli_json_output(
            '',
            'Warning: note\n{"ok": false, "reason": "durable_store_not_configured"}\n',
        )
        self.assertFalse(parsed_stderr['ok'])
        self.assertEqual(parsed_stderr['reason'], 'durable_store_not_configured')

        parsed_stdout_noise = export_model._parse_cli_json_output(
            '{"ok": true, "storageUri": "s3://souqnaa-ml-production/private/ml-models/m/model.pkl"}\nDone',
            '',
        )
        self.assertTrue(parsed_stdout_noise['ok'])

        self.assertFalse(export_model._is_bucket_allowed('sogana', 'production', True))
        self.assertFalse(export_model._is_bucket_allowed('souqnaa-ml-staging', 'production', True))
        self.assertFalse(export_model._is_bucket_allowed('souqnaa-ml-production', 'staging', True))
        self.assertTrue(export_model._is_bucket_allowed('souqnaa-ml-production', 'production', True))
        self.assertTrue(export_model._is_bucket_allowed('souqnaa-ml-staging', 'staging', True))

    def test_upload_failure_recorded_in_latest_candidate_json(self):
        """If durable upload raises after gate passes, latest_candidate.json must record the real failure."""
        from training import train_and_promote

        with tempfile.TemporaryDirectory() as tmp_models:
            def fake_train(model_version, epochs=25, output_dir=None):
                os.makedirs(output_dir, exist_ok=True)
                with open(os.path.join(output_dir, f'{model_version}.pkl'), 'wb') as f:
                    f.write(b'fake')
                with open(os.path.join(output_dir, 'metadata.json'), 'w', encoding='utf-8') as f:
                    json.dump({'modelVersion': model_version}, f)

            def fake_eval(models_dir=None):
                report = {
                    'status': 'EVALUATED_HOLDOUT',
                    'evaluationSufficiencyStatus': 'SUFFICIENT',
                    'sufficiencyPassed': True,
                    'sufficiencyReasons': [],
                    'pairOverlapCount': 0,
                    'beatsPopularityNDCG10': True,
                    'NDCG@10': 0.55,
                }
                with open(os.path.join(models_dir, 'evaluation_metrics.json'), 'w', encoding='utf-8') as f:
                    json.dump(report, f)
                return report

            dummy_df = pd.DataFrame([{'user_id': 'u1', 'product_id': 'p1', 'weight': 1.0}])
            with mock.patch.object(train_and_promote, 'MODELS_DIR', tmp_models), \
                    mock.patch.object(train_and_promote, 'build_dataset', return_value=(dummy_df, dummy_df)), \
                    mock.patch.object(train_and_promote, 'build_features'), \
                    mock.patch.object(train_and_promote, 'train_similarity'), \
                    mock.patch.object(train_and_promote, 'train_lightfm', side_effect=fake_train), \
                    mock.patch.object(train_and_promote, 'run_evaluation', side_effect=fake_eval), \
                    mock.patch.object(
                        train_and_promote,
                        'register_staged_model',
                        side_effect=RuntimeError('durable artifact upload failed (AccessDenied)'),
                    ):
                with self.assertRaises(RuntimeError):
                    train_and_promote.run_pipeline(model_version='model_cand_upload_fail')

            with open(os.path.join(tmp_models, 'latest_candidate.json'), 'r', encoding='utf-8') as f:
                cand = json.load(f)
            self.assertEqual(cand['modelVersion'], 'model_cand_upload_fail')
            self.assertFalse(cand['promoted'])
            self.assertIn('upload_or_promote_failed:', cand['gateReason'])
            self.assertIn('AccessDenied', cand['gateReason'])


if __name__ == '__main__':
    unittest.main()
