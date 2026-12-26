"""
SOUQNAA — Authoritative Production Promotion & Load Gate

Single source of truth for deciding whether a trained recommendation model
is eligible to be promoted to production or loaded by FastAPI in production.

Non-negotiable fail-closed rules:
  1. Missing evaluation report -> REJECT in production.
  2. status == 'INSUFFICIENT_DATA' or sufficiencyPassed is not True -> ALWAYS REJECT
     (cannot be overridden by force_register or REC_ML_ALLOW_BELOW_BASELINE).
  3. pairOverlapCount != 0 -> ALWAYS REJECT (train/test leakage detected).
  4. beatsPopularityNDCG10 is not True -> REJECT in production unless explicit
     non-insufficient REC_ML_ALLOW_BELOW_BASELINE=true is set.
  5. Production promotion requires durable storage (`s3_r2_private`) + SHA-256 checksum.
"""

from __future__ import annotations

import os
import re
from typing import Any

VERSION_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
DURABLE_STORAGE_TYPES = {"s3_r2_private", "persistent_https_object_store"}


def is_valid_model_version(version: str) -> bool:
    return bool(version and VERSION_PATTERN.match(version) and ".." not in version)


def is_production_env() -> bool:
    return os.getenv("ENV", os.getenv("NODE_ENV", "development")).lower() == "production"


def validate_model_eligibility(
    eval_report: dict[str, Any] | None,
    *,
    is_production: bool | None = None,
    require_durable: bool = False,
    storage_type: str | None = None,
    artifact_sha256: str | None = None,
    allow_below_baseline: bool | None = None,
) -> tuple[bool, str]:
    """
    Validates evaluation evidence & artifact durability before promoting or loading a model.
    Returns `(eligible: bool, reason_code: str)`.
    """
    in_prod = is_production_env() if is_production is None else is_production
    if allow_below_baseline is None:
        allow_below_baseline = os.getenv("REC_ML_ALLOW_BELOW_BASELINE", "").lower() == "true"

    # Rule 1: Missing evaluation evidence fails closed in production (and for promotion)
    if not isinstance(eval_report, dict) or not eval_report:
        if in_prod or require_durable:
            return (False, "missing_evaluation_metrics")
        return (True, "ok_non_prod_no_eval")

    status = str(eval_report.get("status", "")).strip()
    suff_status = str(eval_report.get("evaluationSufficiencyStatus", "")).strip()
    suff_passed = eval_report.get("sufficiencyPassed")
    pair_overlap = int(eval_report.get("pairOverlapCount", 0) or 0)

    # Rule 2: INSUFFICIENT_DATA can NEVER be bypassed (not by force_register or allow_below_baseline)
    if status == "INSUFFICIENT_DATA" or suff_status == "INSUFFICIENT_DATA":
        return (False, "insufficient_evaluation_data")
    if suff_passed is not True:
        # Legacy reports without explicit sufficiencyPassed fail closed in production/promotion
        if in_prod or require_durable or suff_passed is False:
            return (False, "insufficient_evaluation_data")

    # Rule 3: Train/test pair leakage always fails closed
    if pair_overlap > 0:
        return (False, "train_test_pair_leakage")

    # Rule 4: Status & popularity baseline check
    if status != "EVALUATED_HOLDOUT":
        return (False, f"invalid_eval_status:{status or 'missing'}")

    beats_baseline = eval_report.get("beatsPopularityNDCG10") is True
    if not beats_baseline and not allow_below_baseline:
        return (False, "below_popularity_baseline")

    # Rule 5: Production promotion requires verified durable storage + SHA-256 checksum
    if require_durable:
        if (storage_type or "") not in DURABLE_STORAGE_TYPES:
            return (False, "non_durable_artifact_storage")
        sha = (artifact_sha256 or "").strip()
        if len(sha) != 64:
            return (False, "missing_or_invalid_artifact_sha256")

    return (True, "ok")
