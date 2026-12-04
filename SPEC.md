# `yt-bench` Public Specification (v1.0)

This specification defines the data formats, eligibility filters, commitment rules, and evaluation metrics for `yt-bench`.

## 1. Benchmark Tracks

### Track 1: Rolling Forward Breakout Ranking

A weekly snapshot freezes newly published long-form videos from a fixed panel of public channels shortly after publish (`t0`). Entrants score the frozen JSONL manifest before outcomes resolve. Outcomes resolve automatically at **Day 7** (`d7`, fast signal) and **Day 30** (`d30`, headline score), each with a `±24h` read tolerance.

Track 1 defines three progressive input tiers:

| Tier ID | Inputs available at `t0` | Stage |
|---|---|---|
| `T1_TITLE` | Channel metadata, prior `channel_history`, title, planned duration | Title and concept |
| `T2_PACKAGE` | `T1_TITLE` inputs plus frozen launch thumbnail | Title and thumbnail |
| `T3_HOOK` | `T2_PACKAGE` inputs plus opening transcript hook (first ~45s, when available) | Full pre-publish package |

### Track 2: Same-Video A/B Packaging Choice

Given one video and two candidate packaging arms (`arm_a` and `arm_b`), entrants predict the winning arm (`"a"`, `"b"`, or `"tie"`).

Sources stay separate in all reports, alongside an equal-source weighted summary:

- `studio`: Creator-donated YouTube Studio Test & Compare outcomes.
- `wayback`: Public Test & Compare arms captured via Wayback Machine.
- `rotations`: Settled packaging rotations with observed post-swap view lift.

Winner labels live only in `outcomes-track2-ab.jsonl` and never appear in `manifest-track2-ab.jsonl`.

## 2. Eligibility and Fairness Rules

### Channel eligibility (Track 1)

1. Public YouTube channel (`organization_id IS NULL`).
2. Long-form uploads (`duration_seconds > 180`).
3. At least `10` peer uploads under the post-`2026-08-24` view-counting rule.
4. Per-channel headline statistics require `n >= 50` resolved videos. Rolling weekly interim tables require `n >= 20` and carry the `INTERIM_LOW_N` flag.

### Video eligibility (Track 1)

1. Published on or after `2026-08-24T00:00:00.000Z`.
2. First snapshot recorded within `24` hours of publish (`snapshot_at - published_at <= 24h`).
3. Resolved `views >= 100` at the target horizon.
4. Every `channel_history` entry satisfies `read_at < snapshot_at` and `published_at < snapshot_at`.
5. Prediction `input_hash` must match the manifest `input_hash`.
6. Head-to-head comparisons intersect every compared entrant to the exact same video set per channel.

## 3. Frozen Schemas

The repository stores zero copyrighted thumbnail images. Manifests provide `thumbnail_url` and `thumbnail_sha256`.

### Track 1 Manifest (`manifest-track1-YYYY-Www.jsonl`)

Required fields: `schema_version` (`"1.0"`), `cohort_id`, `video_id` (11-char public YouTube ID), `channel_id`, `channel_handle`, `channel_title`, `channel_niche`, `published_at`, `snapshot_at`, `duration_seconds`, `title`, `description`, `thumbnail_url`, `thumbnail_sha256`, `opening_hook`, `input_hash`, `channel_history` (`[{ video_id, title, published_at, views_at_cutoff, read_at }]`).

### Track 1 Outcomes (`outcomes-track1-d7.jsonl`, `outcomes-track1-d30.jsonl`)

Required fields: `video_id`, `channel_id`, `age_days` (`7 | 30`), `views`, `rel`, `read_at`, `view_rule_start`.

### Track 1 Predictions (`predictions-<entrant>-<cohort>.jsonl`)

Required fields: `schema_version` (`"1.0"`), `cohort_id`, `tier` (`T1_TITLE | T2_PACKAGE | T3_HOOK`), `entrant_id`, `entrant_tier` (`zero_shot_llm | context_llm | specialized_system`), `video_id`, `input_hash`, `score`, `predicted_log_views_d30`, `interval_lo80_d30`, `interval_hi80_d30`, `latency_ms`, `cost_usd` (`number | null`; `null` for proprietary systems), `scored_at`.

### Track 2 Manifest, Outcomes, and Predictions

- Manifest: `schema_version`, `pair_id`, `video_id`, `channel_handle`, `source`, `modality` (`thumbnail | title | both`), `arm_a`, `arm_b`, optional `input_hash`.
- Outcomes: `pair_id`, `winner_arm` (`"a" | "b"`), optional `margin`, `quality`.
- Predictions: `schema_version`, `pair_id`, `entrant_id`, `entrant_tier`, `predicted_arm` (`"a" | "b" | "tie"`), `latency_ms`, `cost_usd`, `scored_at`.

## 4. Pre-Outcome Commitment Protocol

1. Sort prediction rows canonically and compute the SHA-256 digest of canonical JSON lines.
2. Record `predictions_sha256`, `prediction_count`, `entrant_id`, `cohort_id`, and `committed_at` in `commitment.json`.
3. A Track 1 submission is `FORWARD_VALID` when `committed_at <= earliest_published_at + 72h` and the hash matches.
4. Late submissions receive the `RETROSPECTIVE` flag and stay off the live forward leaderboard.

## 5. Evaluation Metrics

### Track 1 ground truth

For each video `v` and horizon `age` in `{7, 30}`:

`rel_age(v) = ln(views_age(v)) - median_{p in peers(v)}(ln(views_age(p)))`

### Track 1 metrics

- **Headline pairwise accuracy:** Equal-weight mean across channels of `(1 + tau_b) / 2`.
- **Conservative pairwise accuracy:** `(C + 0.5 * T) / pairs`, verified equal to `(1 + tau_a) / 2`.
- **Significance and uncertainty:** Seeded one-sided and two-sided permutation p-values on `tau_b` (`B = 10,000` default) per channel, plus 1,000-resample channel-bootstrap 95% confidence intervals on aggregate means.
- **Creator decision lift:** `top_quintile_3x_rate` (`rel >= ln(3)`), `top_quintile_5x_rate` (`rel >= ln(5)`), and `top_quintile_flop_rate` (`rel <= ln(0.5)`), using order-invariant fractional boundary weighting on score ties.
- **Optional forecasting sub-score:** Log-view MAE, 80% central interval pinball loss (`tau = 0.1, 0.9`), and empirical 80% coverage.
- **Efficiency:** Mean `cost_usd` per video, median `latency_ms` per video, and accuracy-vs-cost Pareto optimality.

### Track 2 metrics

- Binary choice accuracy with symmetric `0.5` credit for ties and Wilson 95% confidence intervals, reported overall, by `source`, by `modality`, and as an equal-source weighted summary.
