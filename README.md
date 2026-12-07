# yt-bench

`yt-bench` is a standalone, open-source, forward-only benchmark harness for predicting YouTube video performance. It has zero external runtime dependencies and runs under Bun.

Built and maintained by **[Hitfactor](https://hitfactorapp.com)**.

- **Live leaderboard:** https://hitfactorapp.com/benchmark
- **Repository:** https://github.com/HitfactorApp/yt-bench
- **Submit predictions:** https://github.com/HitfactorApp/yt-bench/pulls

## Goals

1. Measure pre-publish YouTube prediction with zero training-data contamination.
2. Compare specialized systems and stock frontier LLMs on the same frozen inputs.
3. Measure accuracy together with cost and latency per video.
4. Provide an auditable commitment protocol and deterministic scoring CLI.

## Cohorts vs. Fixtures

- `cohorts/<cohort_id>/` holds real public YouTube manifests (for example `cohorts/2026-W49/manifest-track1-2026-W49.jsonl`). New weekly forward cohorts publish every Wednesday at 14:15 UTC.
- `fixtures/` holds synthetic test data with placeholder channel and video IDs for unit tests, `--dry-run` checks, and local `score` verification. Do not pass `fixtures/` manifests to `fetch-thumbs`.

## Quickstart

Run the test suite:

```bash
bun test tests/
```

Score the included Track 1 synthetic cohort (Day 30):

```bash
bun src/cli.ts score \
  --manifest fixtures/manifest-track1-2026-W49.jsonl \
  --outcomes fixtures/outcomes-track1-d30.jsonl \
  --predictions fixtures/predictions-zero-shot-2026-W49.jsonl,fixtures/predictions-context-rich-2026-W49.jsonl,fixtures/predictions-specialized-2026-W49.jsonl \
  --commitments fixtures/commitment-zero-shot-2026-W49.json,fixtures/commitment-context-rich-2026-W49.json,fixtures/commitment-specialized-2026-W49.json \
  --horizon d30 \
  --out /tmp/yt-bench-out
```

Score the Track 2 A/B packaging fixture:

```bash
bun src/cli.ts score \
  --manifest fixtures/manifest-track2-ab.jsonl \
  --outcomes fixtures/outcomes-track2-ab.jsonl \
  --predictions fixtures/predictions-ab-zero-shot.jsonl,fixtures/predictions-ab-context-rich.jsonl,fixtures/predictions-ab-specialized.jsonl \
  --horizon ab \
  --out /tmp/yt-bench-ab-out
```

## CLI Commands

### 1. Download and verify thumbnails

The repository stores zero copyrighted thumbnail images. Download and hash-verify thumbnails locally from a real cohort manifest before multimodal runs:

```bash
bun src/cli.ts fetch-thumbs \
  --manifest cohorts/2026-W49/manifest-track1-2026-W49.jsonl \
  --out-dir .thumbs
```

### 2. Run reference LLM baselines

Both reference tiers support `--dry-run` (zero network calls) and append-only JSONL caching (`--cache`):

```bash
# Zero-shot tier (target video inputs only)
bun src/cli.ts baseline zero-shot \
  --manifest cohorts/2026-W49/manifest-track1-2026-W49.jsonl \
  --provider anthropic \
  --model claude-opus-5-5 \
  --tier T2_PACKAGE \
  --cache .cache/zero-shot.jsonl \
  --out /tmp/preds-zero-shot.jsonl \
  --dry-run

# Context-rich tier (adds top and bottom prior videos from channel_history)
bun src/cli.ts baseline context-rich \
  --manifest cohorts/2026-W49/manifest-track1-2026-W49.jsonl \
  --provider google \
  --model gemini-4-neon \
  --tier T2_PACKAGE \
  --cache .cache/context-rich.jsonl \
  --out /tmp/preds-context-rich.jsonl \
  --dry-run
```

Supported providers: `anthropic` (`ANTHROPIC_API_KEY`), `openai` (`OPENAI_API_KEY`), `openrouter` (`OPENROUTER_API_KEY`), `google` (`GEMINI_API_KEY` or `GOOGLE_API_KEY`), and `xai` (`XAI_API_KEY`).

### 3. Create and verify pre-outcome commitments

Create a canonical SHA-256 commitment file for sorted predictions:

```bash
bun src/cli.ts commit create \
  --predictions /tmp/preds-zero-shot.jsonl \
  --manifest cohorts/2026-W49/manifest-track1-2026-W49.jsonl \
  --out /tmp/commitment.json
```

Verify hash integrity and the 72-hour forward window (`committed_at <= earliest_published_at + 72h`):

```bash
bun src/cli.ts commit verify \
  --commitment /tmp/commitment.json \
  --predictions /tmp/preds-zero-shot.jsonl \
  --manifest cohorts/2026-W49/manifest-track1-2026-W49.jsonl
```

Late commitments remain scorable for retrospective analysis, receive the `RETROSPECTIVE` flag, and stay off the live forward leaderboard unless `--include-retrospective` is passed.

### 4. Score predictions

`yt-bench score` outputs `leaderboard.json` and `report.md`:

- Track 1 (`--horizon d7` or `--horizon d30`, `--tier T1_TITLE|T2_PACKAGE|T3_HOOK|all`):
  - Intersects every compared entrant to the exact same video set per channel.
  - Reports equal-weight mean per-channel Kendall tau-b accuracy `(1 + tau_b) / 2` with 1,000-resample channel-bootstrap 95% confidence intervals.
  - Reports conservative ties-as-0.5 accuracy `(C + 0.5 * T) / pairs` with an automated `(1 + tau_a) / 2` equivalence check.
  - Computes seeded one-sided and two-sided permutation p-values (`B = 10,000` default).
  - Computes creator decision lift (`top_quintile_3x_rate`, `top_quintile_5x_rate`, `top_quintile_flop_rate`).
  - Computes optional forecasting metrics (log-view MAE, 80% interval pinball loss, empirical 80% coverage).
  - Computes accuracy-vs-cost Pareto optimality and paired head-to-head Wilcoxon tests.
- Track 2 (`--horizon ab`):
  - Intersects every compared entrant to the exact same pair set.
  - Reports binary accuracy with symmetric `0.5` tie credit and Wilson 95% confidence intervals overall, by `source` (`studio`, `wayback`, `rotations`), and by `modality` (`thumbnail`, `title`, `both`).

## Entrant Tiers

| Tier | Description |
|---|---|
| `zero_shot_llm` | Frontier model given only the target video tier inputs. |
| `context_llm` | Frontier model given recent top and bottom videos from `channel_history` in-context. |
| `specialized_system` | Custom pipeline, fine-tuned model, or ranker operating strictly on the `t0` manifest. |

## Submitting Predictions via Pull Request

Place each submission under `submissions/<cohort_id>/<entrant_slug>/` (or `submissions/track2/<entrant_slug>/` for Track 2) containing:

- `predictions-<entrant>-<cohort>.jsonl`
- `commitment.json` (generated by `bun src/cli.ts commit create`)

Verify locally before opening a pull request:

```bash
bun run verify-pr
```

Pull requests automatically run `.github/workflows/verify-pr.yml` (`yt-bench commit verify` and `yt-bench score`).

## Specification and License

See [SPEC.md](./SPEC.md) for the full schema, eligibility rules, and metric definitions.
Released under the [MIT License](./LICENSE).
