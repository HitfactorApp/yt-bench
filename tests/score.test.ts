import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTrack1Commitment } from '../src/commit.ts'
import {
  formatLeaderboardMarkdown,
  runScoreCli,
  scoreTrack1,
  scoreTrack2,
  type Track1Leaderboard,
  type Track2Leaderboard,
} from '../src/score.ts'
import {
  parseJsonl,
  validateTrack1ManifestRow,
  validateTrack1OutcomeRow,
  validateTrack1PredictionRow,
  validateTrack2ManifestRow,
  validateTrack2OutcomeRow,
  validateTrack2PredictionRow,
  type CommitmentRecord,
  type Track1PredictionRow,
  type Track2PredictionRow,
} from '../src/schema.ts'

const FIXTURES = join(import.meta.dir, '..', 'fixtures')

function loadTrack1Fixtures() {
  const manifest = parseJsonl(
    readFileSync(join(FIXTURES, 'manifest-track1-2026-W49.jsonl'), 'utf8'),
    validateTrack1ManifestRow,
  )
  const outcomesD7 = parseJsonl(
    readFileSync(join(FIXTURES, 'outcomes-track1-d7.jsonl'), 'utf8'),
    validateTrack1OutcomeRow,
  )
  const outcomesD30 = parseJsonl(
    readFileSync(join(FIXTURES, 'outcomes-track1-d30.jsonl'), 'utf8'),
    validateTrack1OutcomeRow,
  )
  const zs = parseJsonl(
    readFileSync(join(FIXTURES, 'predictions-zero-shot-2026-W49.jsonl'), 'utf8'),
    validateTrack1PredictionRow,
  )
  const ctx = parseJsonl(
    readFileSync(join(FIXTURES, 'predictions-context-rich-2026-W49.jsonl'), 'utf8'),
    validateTrack1PredictionRow,
  )
  const spec = parseJsonl(
    readFileSync(join(FIXTURES, 'predictions-specialized-2026-W49.jsonl'), 'utf8'),
    validateTrack1PredictionRow,
  )
  const commitments = new Map<string, CommitmentRecord>()
  for (const slug of ['zero-shot', 'context-rich', 'specialized']) {
    const c = JSON.parse(
      readFileSync(join(FIXTURES, `commitment-${slug}-2026-W49.json`), 'utf8'),
    ) as CommitmentRecord
    commitments.set(c.entrant_id, c)
  }
  const predictionsByEntrant = new Map<string, Track1PredictionRow[]>([
    [zs[0]!.entrant_id, zs],
    [ctx[0]!.entrant_id, ctx],
    [spec[0]!.entrant_id, spec],
  ])
  return { manifest, outcomesD7, outcomesD30, predictionsByEntrant, commitments, zs, ctx, spec }
}

describe('Track 1 scoring engine', () => {
  test('scores fixture cohort across d30 and d7 with valid ranking, forecasting, and Pareto frontier', () => {
    const { manifest, outcomesD7, outcomesD30, predictionsByEntrant, commitments } =
      loadTrack1Fixtures()

    const board30 = scoreTrack1({
      manifest,
      outcomes: outcomesD30,
      predictionsByEntrant,
      commitmentsByEntrant: commitments,
      horizonDays: 30,
      permB: 300,
      bootstrapB: 200,
      minChannelN: 20,
    })

    const t2 = board30.tiers.T2_PACKAGE!
    expect(t2.channels_evaluated).toBe(3)
    expect(t2.total_intersected_videos).toBe(60)
    expect(t2.entrants.length).toBe(3)

    // Specialized > Context-Rich > Zero-Shot
    expect(t2.entrants[0]!.entrant_tier).toBe('specialized_system')
    expect(t2.entrants[1]!.entrant_tier).toBe('context_llm')
    expect(t2.entrants[2]!.entrant_tier).toBe('zero_shot_llm')
    expect(t2.entrants[0]!.headline_accuracy_taub).toBeGreaterThan(
      t2.entrants[1]!.headline_accuracy_taub,
    )
    expect(t2.entrants[1]!.headline_accuracy_taub).toBeGreaterThan(
      t2.entrants[2]!.headline_accuracy_taub,
    )

    // Specialized entrant has forecasting sub-scores & is Pareto optimal
    expect(t2.entrants[0]!.forecasting.nMae).toBe(60)
    expect(t2.entrants[0]!.forecasting.logViewMae).not.toBeNull()
    expect(t2.entrants[0]!.forecasting.pinballLoss80).not.toBeNull()
    expect(t2.entrants[0]!.forecasting.empiricalCoverage80).toBeGreaterThan(0.5)
    expect(t2.entrants[0]!.efficiency.pareto_optimal).toBe(true)
    expect(t2.entrants[0]!.commitment?.status).toBe('FORWARD_VALID')

    // All channels flagged INTERIM_LOW_N since n=20 < 50
    for (const ch of t2.entrants[0]!.per_channel) {
      expect(ch.flags).toContain('INTERIM_LOW_N')
      expect(ch.n_final).toBe(20)
    }

    const board7 = scoreTrack1({
      manifest,
      outcomes: outcomesD7,
      predictionsByEntrant,
      horizonDays: 7,
      permB: 200,
      bootstrapB: 100,
      minChannelN: 20,
    })
    expect(board7.horizon_days).toBe(7)
    expect(board7.tiers.T2_PACKAGE!.total_intersected_videos).toBe(60)
  })

  test('enforces exact head-to-head intersection denominators across entrants', () => {
    const { manifest, outcomesD30, zs, ctx, spec } = loadTrack1Fixtures()
    // Drop 3 videos from the first channel for zero-shot only
    const firstChannelId = manifest[0]!.channel_id
    const dropIds = new Set(
      manifest
        .filter((m) => m.channel_id === firstChannelId)
        .slice(0, 3)
        .map((m) => m.video_id),
    )
    const zsTrimmed = zs.filter((p) => !dropIds.has(p.video_id))

    const board = scoreTrack1({
      manifest,
      outcomes: outcomesD30,
      predictionsByEntrant: new Map([
        [zs[0]!.entrant_id, zsTrimmed],
        [ctx[0]!.entrant_id, ctx],
        [spec[0]!.entrant_id, spec],
      ]),
      horizonDays: 30,
      permB: 100,
      bootstrapB: 100,
      minChannelN: 15,
    })

    const t2 = board.tiers.T2_PACKAGE!
    expect(t2.total_intersected_videos).toBe(57)
    for (const entrant of t2.entrants) {
      const ch0 = entrant.per_channel.find((c) => c.channel_id === firstChannelId)!
      expect(ch0.n_final).toBe(17)
      if (entrant.entrant_id === zs[0]!.entrant_id) {
        expect(ch0.n_pre_intersection).toBe(17)
      } else {
        expect(ch0.n_pre_intersection).toBe(20)
      }
    }
  })

  test('filters low-view, pre-view-rule, stale-snapshot, and hash-mismatched rows', () => {
    const { manifest, outcomesD30, zs, spec } = loadTrack1Fixtures()
    const modManifest = manifest.map((m, idx) => {
      if (idx === 0) {
        return {
          ...m,
          published_at: '2026-08-01T12:00:00.000Z',
          snapshot_at: '2026-08-01T13:00:00.000Z',
        }
      }
      if (idx === 1) {
        return {
          ...m,
          snapshot_at: new Date(Date.parse(m.published_at) + 30 * 3600 * 1000).toISOString(),
        }
      }
      return m
    })
    const modOutcomes = outcomesD30.map((o, idx) =>
      idx === 2 ? { ...o, views: 42 } : o,
    )
    const modSpec = spec.map((p, idx) =>
      idx === 3 ? { ...p, input_hash: 'bad-hash' } : p,
    )

    const board = scoreTrack1({
      manifest: modManifest,
      outcomes: modOutcomes,
      predictionsByEntrant: new Map([
        [zs[0]!.entrant_id, zs],
        [spec[0]!.entrant_id, modSpec],
      ]),
      horizonDays: 30,
      permB: 100,
      bootstrapB: 100,
      minChannelN: 15,
    })

    const fs = board.tiers.T2_PACKAGE!.filter_summary
    expect(fs.excluded_pre_view_rule).toBe(1)
    expect(fs.excluded_snapshot_lag).toBe(1)
    expect(fs.excluded_low_views).toBe(1)
    expect(fs.rejected_hash_mismatches).toBe(1)
    expect(board.tiers.T2_PACKAGE!.total_intersected_videos).toBe(56)
  })

  test('excludes RETROSPECTIVE entrants from live forward leaderboard by default', () => {
    const { manifest, outcomesD30, predictionsByEntrant, commitments, ctx } =
      loadTrack1Fixtures()

    const lateCommitment = createTrack1Commitment({
      predictions: ctx,
      manifest,
      committedAt: '2026-12-10T00:00:00.000Z', // > 72h late
    })
    const modCommitments = new Map(commitments)
    modCommitments.set(ctx[0]!.entrant_id, lateCommitment)

    const liveBoard = scoreTrack1({
      manifest,
      outcomes: outcomesD30,
      predictionsByEntrant,
      commitmentsByEntrant: modCommitments,
      horizonDays: 30,
      permB: 100,
      bootstrapB: 100,
      minChannelN: 20,
    })

    const t2 = liveBoard.tiers.T2_PACKAGE!
    expect(t2.entrants.length).toBe(2)
    expect(t2.retrospective_entrants.length).toBe(1)
    expect(t2.retrospective_entrants[0]!.entrant_id).toBe(ctx[0]!.entrant_id)
    expect(t2.retrospective_entrants[0]!.commitment?.status).toBe('RETROSPECTIVE')
  })

  test('rejects tampered commitments, quarantines low-coverage abstainers, and gates Day 30 forecasts off Day 7', () => {
    const { manifest, outcomesD7, outcomesD30, predictionsByEntrant, commitments, ctx, spec } =
      loadTrack1Fixtures()

    const tamperedCommitments = new Map(commitments)
    const specComm = tamperedCommitments.get(spec[0]!.entrant_id)!
    tamperedCommitments.set(spec[0]!.entrant_id, {
      ...specComm,
      predictions_sha256: '0'.repeat(64),
    })

    const boardTampered = scoreTrack1({
      manifest,
      outcomes: outcomesD30,
      predictionsByEntrant,
      commitmentsByEntrant: tamperedCommitments,
      horizonDays: 30,
      permB: 100,
      bootstrapB: 100,
      minChannelN: 20,
      includeRetrospective: true,
    })
    const idsAfterTamper = [
      ...boardTampered.tiers.T2_PACKAGE!.entrants,
      ...boardTampered.tiers.T2_PACKAGE!.retrospective_entrants,
    ].map((e) => e.entrant_id)
    expect(idsAfterTamper).not.toContain(spec[0]!.entrant_id)

    // Selective abstainer (<95% coverage) must not shrink competitors' denominator
    const partialPreds = new Map(predictionsByEntrant)
    partialPreds.set(ctx[0]!.entrant_id, ctx.slice(0, 30))
    const boardCov = scoreTrack1({
      manifest,
      outcomes: outcomesD30,
      predictionsByEntrant: partialPreds,
      horizonDays: 30,
      permB: 100,
      bootstrapB: 100,
      minChannelN: 20,
    })
    expect(boardCov.tiers.T2_PACKAGE!.total_intersected_videos).toBe(60)
    expect(boardCov.tiers.T2_PACKAGE!.entrants.map((e) => e.entrant_id)).not.toContain(
      ctx[0]!.entrant_id,
    )

    // Day 7 must not evaluate predicted_log_views_d30 against Day 7 views
    const boardD7 = scoreTrack1({
      manifest,
      outcomes: outcomesD7,
      predictionsByEntrant,
      horizonDays: 7,
      permB: 100,
      bootstrapB: 100,
      minChannelN: 20,
    })
    const specD7 = boardD7.tiers.T2_PACKAGE!.entrants.find(
      (e) => e.entrant_id === spec[0]!.entrant_id,
    )!
    expect(specD7.forecasting.nMae).toBe(0)
    expect(Number.isFinite(specD7.pair_weighted_accuracy_taub)).toBe(true)
  })
})

describe('Track 2 scoring and CLI end-to-end', () => {
  test('scores Track 2 with source separation and symmetric tie credit', () => {
    const manifest = parseJsonl(
      readFileSync(join(FIXTURES, 'manifest-track2-ab.jsonl'), 'utf8'),
      validateTrack2ManifestRow,
    )
    const outcomes = parseJsonl(
      readFileSync(join(FIXTURES, 'outcomes-track2-ab.jsonl'), 'utf8'),
      validateTrack2OutcomeRow,
    )
    const predsByEntrant = new Map<string, Track2PredictionRow[]>()
    for (const file of [
      'predictions-ab-zero-shot.jsonl',
      'predictions-ab-context-rich.jsonl',
      'predictions-ab-specialized.jsonl',
    ]) {
      const rows = parseJsonl(
        readFileSync(join(FIXTURES, file), 'utf8'),
        validateTrack2PredictionRow,
      )
      predsByEntrant.set(rows[0]!.entrant_id, rows)
    }

    const board = scoreTrack2({
      manifest,
      outcomes,
      predictionsByEntrant: predsByEntrant,
    })
    expect(board.pairs_intersected).toBe(18)
    expect(board.entrants.length).toBe(3)
    expect(board.entrants[0]!.entrant_tier).toBe('specialized_system')
    expect(board.entrants[0]!.accuracy.overall.accuracy).toBeCloseTo(15 / 18, 12)
    expect(board.entrants[1]!.accuracy.overall.accuracy).toBeCloseTo(12 / 18, 12)
    // Zero-shot has 8 wins + 2 ties (0.5 each) = 9 / 18 = 0.50
    expect(board.entrants[2]!.accuracy.overall.ties).toBe(2)
    expect(board.entrants[2]!.accuracy.overall.accuracy).toBeCloseTo(9 / 18, 12)
    expect(board.entrants[0]!.accuracy.bySource.studio.n).toBe(6)
    expect(board.entrants[0]!.accuracy.bySource.wayback.n).toBe(6)
    expect(board.entrants[0]!.accuracy.bySource.rotations.n).toBe(6)

    const md = formatLeaderboardMarkdown(board)
    expect(md).toContain('Track 2 Leaderboard')
    expect(md).toContain('specialized/example-ranker-v1')
  })

  test('end-to-end CLI writes valid leaderboard.json and report.md for Track 1 and Track 2', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'yt-bench-score-'))
    try {
      const exit1 = runScoreCli([
        '--manifest',
        join(FIXTURES, 'manifest-track1-2026-W49.jsonl'),
        '--outcomes',
        join(FIXTURES, 'outcomes-track1-d30.jsonl'),
        '--predictions',
        [
          join(FIXTURES, 'predictions-zero-shot-2026-W49.jsonl'),
          join(FIXTURES, 'predictions-context-rich-2026-W49.jsonl'),
          join(FIXTURES, 'predictions-specialized-2026-W49.jsonl'),
        ].join(','),
        '--commitments',
        [
          join(FIXTURES, 'commitment-zero-shot-2026-W49.json'),
          join(FIXTURES, 'commitment-context-rich-2026-W49.json'),
          join(FIXTURES, 'commitment-specialized-2026-W49.json'),
        ].join(','),
        '--horizon',
        'd30',
        '--perm-b',
        '200',
        '--bootstrap-b',
        '100',
        '--out',
        outDir,
      ])
      expect(exit1).toBe(0)

      const json1 = JSON.parse(
        readFileSync(join(outDir, 'leaderboard.json'), 'utf8'),
      ) as Track1Leaderboard
      expect(json1.track).toBe('track1')
      expect(json1.tiers.T2_PACKAGE!.entrants.length).toBe(3)
      const md1 = readFileSync(join(outDir, 'report.md'), 'utf8')
      expect(md1).toContain('# yt-bench Track 1 Leaderboard (Day 30)')

      const abJsonPath = join(outDir, 'leaderboard-ab.json')
      const exit2 = runScoreCli([
        '--manifest',
        join(FIXTURES, 'manifest-track2-ab.jsonl'),
        '--outcomes',
        join(FIXTURES, 'outcomes-track2-ab.jsonl'),
        '--predictions',
        [
          join(FIXTURES, 'predictions-ab-zero-shot.jsonl'),
          join(FIXTURES, 'predictions-ab-context-rich.jsonl'),
          join(FIXTURES, 'predictions-ab-specialized.jsonl'),
        ].join(','),
        '--horizon',
        'ab',
        '--out',
        abJsonPath,
      ])
      expect(exit2).toBe(0)
      const json2 = JSON.parse(readFileSync(abJsonPath, 'utf8')) as Track2Leaderboard
      expect(json2.track).toBe('track2')
      expect(json2.pairs_intersected).toBe(18)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
