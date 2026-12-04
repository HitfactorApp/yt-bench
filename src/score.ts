#!/usr/bin/env bun
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import {
  verifyTrack1Commitment,
  verifyTrack2Commitment,
  type CommitmentVerificationResult,
} from './commit.ts'
import {
  SCHEMA_VERSION,
  TRACK1_TIERS,
  VIEW_RULE_START_ISO,
  parseJsonl,
  validateCommitmentRecord,
  validateTrack1ManifestRow,
  validateTrack1OutcomeRow,
  validateTrack1PredictionRow,
  validateTrack2ManifestRow,
  validateTrack2OutcomeRow,
  validateTrack2PredictionRow,
  type CommitmentRecord,
  type CommitmentStatus,
  type EntrantTier,
  type Track1Horizon,
  type Track1ManifestRow,
  type Track1OutcomeRow,
  type Track1PredictionRow,
  type Track1Tier,
  type Track2ManifestRow,
  type Track2OutcomeRow,
  type Track2PredictionRow,
} from './schema.ts'
import {
  assertTauATiesHalfEquivalence,
  channelBootstrapCI,
  creatorDecisionLift,
  forecastingMetrics,
  hashStringToSeed,
  kendallTauA,
  kendallTauB,
  kendallTauBAccuracy,
  mean,
  median,
  pairwiseConcordanceTiesHalf,
  paretoFrontierIds,
  permutationTauBPValue,
  spearmanRho,
  track2Accuracy,
  wilcoxonSignedRankExact,
  type BootstrapCIResult,
  type CreatorDecisionLift,
  type ForecastingMetrics,
  type Track2AccuracySummary,
  type Track2EvaluationItem,
} from './stats.ts'

export const MAX_SNAPSHOT_LAG_MS = 24 * 60 * 60 * 1000
export const MIN_ELIGIBLE_VIEWS = 100
export const HEADLINE_CHANNEL_MIN_N = 50
export const INTERIM_CHANNEL_MIN_N = 20

export interface CommitmentSummary {
  status: CommitmentStatus
  valid: boolean
  hash_valid: boolean
  predictions_sha256: string
  committed_at: string
  deadline_at: string | null
  errors: string[]
  warnings: string[]
}

export interface Track1ChannelMetrics {
  channel_id: string
  channel_handle: string
  channel_title: string
  n_pre_intersection: number
  n_final: number
  tau_b: number
  accuracy_taub: number
  tau_a: number
  accuracy_ties_half: number
  spearman_rho: number | null
  spearman_p: number | null
  perm_p_one: number
  perm_p_two: number
  perm_B: number
  perm_seed: number
  significant: boolean
  decision_lift: CreatorDecisionLift
  forecasting: ForecastingMetrics
  mean_cost_usd: number | null
  median_latency_ms: number
  flags: string[]
}

export interface Track1EntrantSummary {
  rank: number
  entrant_id: string
  entrant_tier: EntrantTier
  tier: Track1Tier
  channels_included: number
  total_videos: number
  headline_accuracy_taub: number
  pair_weighted_accuracy_taub: number
  accuracy_taub_ci95: BootstrapCIResult
  accuracy_ties_half: number
  accuracy_ties_half_ci95: BootstrapCIResult
  mean_spearman_rho: number | null
  significant_channels: number
  decision_lift: {
    top_quintile_3x_rate: number
    top_quintile_5x_rate: number
    top_quintile_flop_rate: number
    pooled: CreatorDecisionLift
  }
  forecasting: ForecastingMetrics
  efficiency: {
    mean_cost_usd: number | null
    median_latency_ms: number
    pareto_optimal: boolean
  }
  commitment: CommitmentSummary | null
  per_channel: Track1ChannelMetrics[]
}

export interface HeadToHeadComparison {
  entrant_a: string
  entrant_b: string
  channels: number
  wins_a: number
  wins_b: number
  ties: number
  mean_delta_accuracy_taub: number
  wilcoxon_p_two: number | null
}

export interface Track1TierReport {
  tier: Track1Tier
  horizon_days: Track1Horizon
  channels_evaluated: number
  total_intersected_videos: number
  excluded_channels: Array<{
    channel_id: string
    channel_handle: string
    n_final: number
    reason: string
  }>
  filter_summary: {
    manifest_videos: number
    eligible_videos: number
    excluded_pre_view_rule: number
    excluded_snapshot_lag: number
    excluded_missing_outcome: number
    excluded_low_views: number
    rejected_hash_mismatches: number
  }
  entrants: Track1EntrantSummary[]
  retrospective_entrants: Track1EntrantSummary[]
  head_to_head: HeadToHeadComparison[]
}

export interface Track1Leaderboard {
  schema_version: '1.0'
  track: 'track1'
  cohort_ids: string[]
  horizon_days: Track1Horizon
  generated_at: string
  config: {
    perm_B: number
    bootstrap_B: number
    min_channel_n: number
    view_rule_start: string
    min_views: number
    max_snapshot_lag_hours: number
    include_retrospective: boolean
  }
  tiers: Partial<Record<Track1Tier, Track1TierReport>>
}

export interface Track2EntrantSummary {
  rank: number
  entrant_id: string
  entrant_tier: EntrantTier
  n_pre_intersection: number
  n_final: number
  accuracy: Track2AccuracySummary
  efficiency: {
    mean_cost_usd: number | null
    median_latency_ms: number
    pareto_optimal: boolean
  }
  commitment: CommitmentSummary | null
}

export interface Track2Leaderboard {
  schema_version: '1.0'
  track: 'track2'
  generated_at: string
  pairs_in_manifest: number
  pairs_with_outcomes: number
  pairs_intersected: number
  rejected_hash_mismatches: number
  entrants: Track2EntrantSummary[]
  retrospective_entrants: Track2EntrantSummary[]
}

export type LeaderboardOutput = Track1Leaderboard | Track2Leaderboard

export interface ScoreTrack1Options {
  manifest: readonly Track1ManifestRow[]
  outcomes: readonly Track1OutcomeRow[]
  predictionsByEntrant: ReadonlyMap<string, readonly Track1PredictionRow[]>
  commitmentsByEntrant?: ReadonlyMap<string, CommitmentRecord>
  horizonDays?: Track1Horizon
  tiers?: readonly Track1Tier[]
  permB?: number
  bootstrapB?: number
  minChannelN?: number
  minCoverageRatio?: number
  requireCommitments?: boolean
  allowRetrospectiveSnapshots?: boolean
  seed?: number
  includeRetrospective?: boolean
  generatedAt?: string
}

function toCommitmentSummary(
  record: CommitmentRecord,
  verification: CommitmentVerificationResult,
): CommitmentSummary {
  return {
    status: verification.status,
    valid: verification.valid,
    hash_valid: verification.hashValid,
    predictions_sha256: record.predictions_sha256,
    committed_at: record.committed_at,
    deadline_at: verification.deadlineAt,
    errors: verification.errors,
    warnings: verification.warnings,
  }
}

export function scoreTrack1(opts: ScoreTrack1Options): Track1Leaderboard {
  const horizonDays: Track1Horizon = opts.horizonDays ?? 30
  const permB = opts.permB ?? 10000
  const bootstrapB = opts.bootstrapB ?? 1000
  const minChannelN = opts.minChannelN ?? INTERIM_CHANNEL_MIN_N
  const minCoverageRatio = opts.minCoverageRatio ?? 0.95
  const requireCommitments = opts.requireCommitments ?? Boolean(opts.commitmentsByEntrant && opts.commitmentsByEntrant.size > 0)
  const baseSeed = opts.seed ?? 20260824
  const includeRetrospective = opts.includeRetrospective ?? false
  const allowRetrospectiveSnapshots = opts.allowRetrospectiveSnapshots ?? false
  const viewRuleStartMs = Date.parse(VIEW_RULE_START_ISO)

  // Map outcomes by video_id for the requested horizon.
  const outcomeByVideo = new Map<string, Track1OutcomeRow>()
  for (const o of opts.outcomes) {
    if (o.age_days === horizonDays) {
      outcomeByVideo.set(o.video_id, o)
    }
  }

  // Filter manifest rows by Track 1 eligibility rules.
  let excludedPreViewRule = 0
  let excludedSnapshotLag = 0
  let excludedMissingOutcome = 0
  let excludedLowViews = 0

  const eligibleManifest = new Map<string, Track1ManifestRow>()
  const cohortSet = new Set<string>()
  for (const row of opts.manifest) {
    cohortSet.add(row.cohort_id)
    const pubMs = Date.parse(row.published_at)
    const snapMs = Date.parse(row.snapshot_at)
    if (pubMs < viewRuleStartMs) {
      excludedPreViewRule++
      continue
    }
    if (!allowRetrospectiveSnapshots && snapMs - pubMs > MAX_SNAPSHOT_LAG_MS) {
      excludedSnapshotLag++
      continue
    }
    const outcome = outcomeByVideo.get(row.video_id)
    if (!outcome) {
      excludedMissingOutcome++
      continue
    }
    if (outcome.views < MIN_ELIGIBLE_VIEWS) {
      excludedLowViews++
      continue
    }
    eligibleManifest.set(row.video_id, row)
  }

  // Verify commitments per entrant (keyed by entrant_id|tier or entrant_id).
  const commitmentInfoByKey = new Map<string, CommitmentSummary>()
  if (opts.commitmentsByEntrant) {
    for (const [key, commitment] of opts.commitmentsByEntrant) {
      const entrantId = commitment.entrant_id
      const allPreds = opts.predictionsByEntrant.get(entrantId) ?? []
      const scopedPreds = commitment.tier
        ? allPreds.filter((p) => p.tier === commitment.tier)
        : allPreds
      const verification = verifyTrack1Commitment({
        commitment,
        predictions: scopedPreds,
        manifest: opts.manifest,
      })
      const summary = toCommitmentSummary(commitment, verification)
      commitmentInfoByKey.set(key, summary)
      if (commitment.tier) {
        commitmentInfoByKey.set(`${entrantId}|${commitment.tier}`, summary)
      }
      if (!commitmentInfoByKey.has(entrantId)) {
        commitmentInfoByKey.set(entrantId, summary)
      }
    }
  }

  // Discover requested tiers.
  const presentTiers = new Set<Track1Tier>()
  for (const preds of opts.predictionsByEntrant.values()) {
    for (const p of preds) presentTiers.add(p.tier)
  }
  const targetTiers: Track1Tier[] = opts.tiers
    ? opts.tiers.filter((t) => presentTiers.has(t))
    : TRACK1_TIERS.filter((t) => presentTiers.has(t))

  const tiersReport: Partial<Record<Track1Tier, Track1TierReport>> = {}

  for (const tier of targetTiers) {
    let rejectedHashMismatches = 0

    // Group valid predictions for this tier by entrant_id -> video_id.
    const liveEntrantPreds = new Map<string, Map<string, Track1PredictionRow>>()
    const retroEntrantPreds = new Map<string, Map<string, Track1PredictionRow>>()
    const entrantTierMeta = new Map<string, EntrantTier>()

    for (const [entrantId, preds] of opts.predictionsByEntrant) {
      const tierPreds = preds.filter((p) => p.tier === tier)
      if (tierPreds.length === 0) continue

      const map = new Map<string, Track1PredictionRow>()
      for (const p of tierPreds) {
        const mRow = eligibleManifest.get(p.video_id)
        if (!mRow) continue
        if (p.input_hash !== mRow.input_hash) {
          rejectedHashMismatches++
          continue
        }
        map.set(p.video_id, p)
        entrantTierMeta.set(entrantId, p.entrant_tier)
      }
      if (map.size === 0) continue

      const comm =
        commitmentInfoByKey.get(`${entrantId}|${tier}`) ??
        commitmentInfoByKey.get(entrantId)

      // Reject tampered or schema-invalid commitments outright from every leaderboard.
      if (comm !== undefined && (!comm.valid || !comm.hash_valid)) {
        continue
      }

      // Enforce coverage floor against eligible manifest to prevent selective abstention
      // from shrinking competitors' evaluation denominators.
      const eligibleCount = eligibleManifest.size
      const failsCoverage =
        eligibleCount >= 10 &&
        opts.predictionsByEntrant.size > 1 &&
        map.size / eligibleCount < minCoverageRatio
      if (failsCoverage) {
        retroEntrantPreds.set(entrantId, map)
        continue
      }

      const missingRequiredCommitment = requireCommitments && comm === undefined
      const isRetro =
        missingRequiredCommitment ||
        (comm !== undefined && comm.status === 'RETROSPECTIVE')
      if (isRetro && !includeRetrospective) {
        retroEntrantPreds.set(entrantId, map)
      } else {
        liveEntrantPreds.set(entrantId, map)
      }
    }

    const activeEntrantIds = [...liveEntrantPreds.keys()].sort()

    // Group eligible manifest videos by channel.
    const channelMeta = new Map<
      string,
      { channel_id: string; channel_handle: string; channel_title: string; videoIds: string[] }
    >()
    for (const mRow of eligibleManifest.values()) {
      let bucket = channelMeta.get(mRow.channel_id)
      if (!bucket) {
        bucket = {
          channel_id: mRow.channel_id,
          channel_handle: mRow.channel_handle,
          channel_title: mRow.channel_title,
          videoIds: [],
        }
        channelMeta.set(mRow.channel_id, bucket)
      }
      bucket.videoIds.push(mRow.video_id)
    }

    const sortedChannels = [...channelMeta.values()].sort((a, b) =>
      a.channel_id < b.channel_id ? -1 : a.channel_id > b.channel_id ? 1 : 0,
    )

    const evaluateGroup = (
      entrantIds: string[],
      predsLookup: Map<string, Map<string, Track1PredictionRow>>,
      intersectionIds: string[],
    ): {
      summaries: Track1EntrantSummary[]
      excludedChannels: Track1TierReport['excluded_channels']
      channelsEvaluated: number
      totalIntersectedVideos: number
      headToHead: HeadToHeadComparison[]
    } => {
      if (entrantIds.length === 0) {
        return {
          summaries: [],
          excludedChannels: [],
          channelsEvaluated: 0,
          totalIntersectedVideos: 0,
          headToHead: [],
        }
      }

      const excludedChannels: Track1TierReport['excluded_channels'] = []
      const includedChannelVideos: Array<{
        meta: { channel_id: string; channel_handle: string; channel_title: string }
        videoIds: string[]
      }> = []

      for (const ch of sortedChannels) {
        const intersected = ch.videoIds
          .filter((vid) =>
            intersectionIds.every((eid) => predsLookup.get(eid)?.has(vid) ?? false),
          )
          .sort()
        if (intersected.length < minChannelN) {
          excludedChannels.push({
            channel_id: ch.channel_id,
            channel_handle: ch.channel_handle,
            n_final: intersected.length,
            reason: `n_final (${intersected.length}) < min_channel_n (${minChannelN})`,
          })
          continue
        }
        includedChannelVideos.push({ meta: ch, videoIds: intersected })
      }

      const totalIntersectedVideos = includedChannelVideos.reduce(
        (acc, c) => acc + c.videoIds.length,
        0,
      )

      const rawSummaries: Track1EntrantSummary[] = []
      for (const eid of entrantIds) {
        const predMap = predsLookup.get(eid)!
        const perChannel: Track1ChannelMetrics[] = []
        const allScores: number[] = []
        const allRels: number[] = []
        const allForecasts: Array<{
          actualLogViews: number
          predictedLogViews: number | null
          lo80: number | null
          hi80: number | null
        }> = []
        const allCosts: number[] = []
        const allLatencies: number[] = []

        for (const ch of includedChannelVideos) {
          const chPreCount = (channelMeta.get(ch.meta.channel_id)?.videoIds ?? []).filter(
            (vid) => predMap.has(vid),
          ).length
          const scores: number[] = []
          const rels: number[] = []
          const forecasts: typeof allForecasts = []
          const costs: number[] = []
          const latencies: number[] = []

          for (const vid of ch.videoIds) {
            const pred = predMap.get(vid)!
            const outcome = outcomeByVideo.get(vid)!
            scores.push(pred.score)
            rels.push(outcome.rel)
            if (pred.cost_usd !== null) costs.push(pred.cost_usd)
            latencies.push(pred.latency_ms)
            const obs =
              horizonDays === 30
                ? {
                    actualLogViews: Math.log(outcome.views),
                    predictedLogViews: pred.predicted_log_views_d30,
                    lo80: pred.interval_lo80_d30,
                    hi80: pred.interval_hi80_d30,
                  }
                : {
                    actualLogViews: Math.log(outcome.views),
                    predictedLogViews: null,
                    lo80: null,
                    hi80: null,
                  }
            forecasts.push(obs)
            allScores.push(pred.score)
            allRels.push(outcome.rel)
            if (pred.cost_usd !== null) allCosts.push(pred.cost_usd)
            allLatencies.push(pred.latency_ms)
            allForecasts.push(obs)
          }

          // Self-check: (1 + tau_a) / 2 === ties-as-0.5 empirical concordance.
          assertTauATiesHalfEquivalence(scores, rels)

          const tauB = kendallTauB(scores, rels)
          const accTauB = kendallTauBAccuracy(scores, rels)
          const tauA = kendallTauA(scores, rels)
          const accTiesHalf = pairwiseConcordanceTiesHalf(scores, rels)
          const sp = spearmanRho(scores, rels)
          const permSeed = hashStringToSeed(`${baseSeed}:${tier}:${ch.meta.channel_id}`)
          const perm = permutationTauBPValue(scores, rels, { B: permB, seed: permSeed })
          const lift = creatorDecisionLift(scores, rels)
          const fc = forecastingMetrics(forecasts)

          const flags: string[] = []
          if (ch.videoIds.length < HEADLINE_CHANNEL_MIN_N) {
            flags.push('INTERIM_LOW_N')
          }
          if (new Set(scores).size <= 1) {
            flags.push('SCORE_COMPRESSED')
          }

          perChannel.push({
            channel_id: ch.meta.channel_id,
            channel_handle: ch.meta.channel_handle,
            channel_title: ch.meta.channel_title,
            n_pre_intersection: chPreCount,
            n_final: ch.videoIds.length,
            tau_b: tauB,
            accuracy_taub: accTauB,
            tau_a: tauA,
            accuracy_ties_half: accTiesHalf,
            spearman_rho: sp ? sp.rho : null,
            spearman_p: sp ? sp.pValue : null,
            perm_p_one: perm.pOne,
            perm_p_two: perm.pTwo,
            perm_B: perm.B,
            perm_seed: perm.seed,
            significant: perm.pOne < 0.05,
            decision_lift: lift,
            forecasting: fc,
            mean_cost_usd: costs.length > 0 ? mean(costs) : null,
            median_latency_ms: median(latencies),
            flags,
          })
        }

        const chTauBAccs = perChannel.map((c) => c.accuracy_taub)
        const chTiesHalfAccs = perChannel.map((c) => c.accuracy_ties_half)
        const chSpearmans = perChannel
          .map((c) => c.spearman_rho)
          .filter((v): v is number => v !== null)

        const bootSeed = hashStringToSeed(`${baseSeed}:boot:${tier}:${eid}`)
        const tauBCi = channelBootstrapCI(chTauBAccs, {
          resamples: bootstrapB,
          seed: bootSeed,
        })
        const tiesHalfCi = channelBootstrapCI(chTiesHalfAccs, {
          resamples: bootstrapB,
          seed: bootSeed + 1,
        })

        const pooledLift = creatorDecisionLift(allScores, allRels)
        const pooledForecast = forecastingMetrics(allForecasts)
        let weightedPairNum = 0
        let weightedPairDen = 0
        for (const ch of perChannel) {
          const pairs = (ch.n_final * (ch.n_final - 1)) / 2
          weightedPairNum += ch.accuracy_taub * pairs
          weightedPairDen += pairs
        }
        const pairWeightedAccuracy =
          weightedPairDen > 0 ? weightedPairNum / weightedPairDen : Number.NaN

        rawSummaries.push({
          rank: 0,
          entrant_id: eid,
          entrant_tier: entrantTierMeta.get(eid)!,
          tier,
          channels_included: perChannel.length,
          total_videos: totalIntersectedVideos,
          headline_accuracy_taub: perChannel.length > 0 ? mean(chTauBAccs) : Number.NaN,
          pair_weighted_accuracy_taub: pairWeightedAccuracy,
          accuracy_taub_ci95: tauBCi,
          accuracy_ties_half: perChannel.length > 0 ? mean(chTiesHalfAccs) : Number.NaN,
          accuracy_ties_half_ci95: tiesHalfCi,
          mean_spearman_rho: chSpearmans.length > 0 ? mean(chSpearmans) : null,
          significant_channels: perChannel.filter((c) => c.significant).length,
          decision_lift: {
            top_quintile_3x_rate:
              perChannel.length > 0
                ? mean(perChannel.map((c) => c.decision_lift.top_quintile_3x_rate))
                : 0,
            top_quintile_5x_rate:
              perChannel.length > 0
                ? mean(perChannel.map((c) => c.decision_lift.top_quintile_5x_rate))
                : 0,
            top_quintile_flop_rate:
              perChannel.length > 0
                ? mean(perChannel.map((c) => c.decision_lift.top_quintile_flop_rate))
                : 0,
            pooled: pooledLift,
          },
          forecasting: pooledForecast,
          efficiency: {
            mean_cost_usd: allCosts.length > 0 ? mean(allCosts) : null,
            median_latency_ms: allLatencies.length > 0 ? median(allLatencies) : 0,
            pareto_optimal: false,
          },
          commitment:
            commitmentInfoByKey.get(`${eid}|${tier}`) ??
            commitmentInfoByKey.get(eid) ??
            null,
          per_channel: perChannel,
        })
      }

      // Self-check: every entrant shares the exact same n_final per channel.
      if (rawSummaries.length > 1) {
        const ref = rawSummaries[0]!
        for (let eIdx = 1; eIdx < rawSummaries.length; eIdx++) {
          const cur = rawSummaries[eIdx]!
          if (cur.per_channel.length !== ref.per_channel.length) {
            throw new Error(
              `Intersection self-check failed: channel count differs for ${cur.entrant_id}`,
            )
          }
          for (let cIdx = 0; cIdx < ref.per_channel.length; cIdx++) {
            if (cur.per_channel[cIdx]!.n_final !== ref.per_channel[cIdx]!.n_final) {
              throw new Error(
                `Intersection self-check failed on ${ref.per_channel[cIdx]!.channel_id}`,
              )
            }
          }
        }
      }

      // Rank by headline tau-b accuracy descending, then ties-as-0.5, then lower cost.
      rawSummaries.sort((a, b) => {
        const diff = b.headline_accuracy_taub - a.headline_accuracy_taub
        if (Math.abs(diff) > 1e-12) return diff
        const tiesDiff = b.accuracy_ties_half - a.accuracy_ties_half
        if (Math.abs(tiesDiff) > 1e-12) return tiesDiff
        return (a.efficiency.mean_cost_usd ?? Number.POSITIVE_INFINITY) - (b.efficiency.mean_cost_usd ?? Number.POSITIVE_INFINITY)
      })
      for (let i = 0; i < rawSummaries.length; i++) {
        rawSummaries[i]!.rank = i + 1
      }

      // Mark Pareto-optimal entrants on (headline_accuracy_taub, mean_cost_usd) for entrants with disclosed cost.
      const frontier = paretoFrontierIds(
        rawSummaries
          .filter((s) => Number.isFinite(s.headline_accuracy_taub) && s.efficiency.mean_cost_usd !== null)
          .map((s) => ({
            id: s.entrant_id,
            accuracy: s.headline_accuracy_taub,
            costUsd: s.efficiency.mean_cost_usd!,
          })),
      )
      for (const s of rawSummaries) {
        s.efficiency.pareto_optimal = frontier.has(s.entrant_id)
      }

      // Head-to-head pairwise win counts and Wilcoxon signed-rank tests.
      const headToHead: HeadToHeadComparison[] = []
      for (let i = 0; i < rawSummaries.length; i++) {
        for (let j = i + 1; j < rawSummaries.length; j++) {
          const a = rawSummaries[i]!
          const b = rawSummaries[j]!
          const diffs: number[] = []
          let winsA = 0
          let winsB = 0
          let ties = 0
          for (let c = 0; c < a.per_channel.length; c++) {
            const delta = a.per_channel[c]!.accuracy_taub - b.per_channel[c]!.accuracy_taub
            diffs.push(delta)
            if (Math.abs(delta) <= 1e-12) ties++
            else if (delta > 0) winsA++
            else winsB++
          }
          const wilcoxon = wilcoxonSignedRankExact(diffs)
          headToHead.push({
            entrant_a: a.entrant_id,
            entrant_b: b.entrant_id,
            channels: diffs.length,
            wins_a: winsA,
            wins_b: winsB,
            ties,
            mean_delta_accuracy_taub: diffs.length > 0 ? mean(diffs) : 0,
            wilcoxon_p_two: wilcoxon ? wilcoxon.pTwo : null,
          })
        }
      }

      return {
        summaries: rawSummaries,
        excludedChannels,
        channelsEvaluated: includedChannelVideos.length,
        totalIntersectedVideos,
        headToHead,
      }
    }

    const liveResult = evaluateGroup(activeEntrantIds, liveEntrantPreds, activeEntrantIds)

    // Score retrospective entrants separately against their own coverage so they
    // remain auditable without shrinking the live forward intersection denominator.
    const retroEntrantIds = [...retroEntrantPreds.keys()].sort()
    const retroSummaries: Track1EntrantSummary[] = []
    for (const rid of retroEntrantIds) {
      const single = evaluateGroup([rid], retroEntrantPreds, [rid])
      if (single.summaries[0]) retroSummaries.push(single.summaries[0])
    }

    tiersReport[tier] = {
      tier,
      horizon_days: horizonDays,
      channels_evaluated: liveResult.channelsEvaluated,
      total_intersected_videos: liveResult.totalIntersectedVideos,
      excluded_channels: liveResult.excludedChannels,
      filter_summary: {
        manifest_videos: opts.manifest.length,
        eligible_videos: eligibleManifest.size,
        excluded_pre_view_rule: excludedPreViewRule,
        excluded_snapshot_lag: excludedSnapshotLag,
        excluded_missing_outcome: excludedMissingOutcome,
        excluded_low_views: excludedLowViews,
        rejected_hash_mismatches: rejectedHashMismatches,
      },
      entrants: liveResult.summaries,
      retrospective_entrants: retroSummaries,
      head_to_head: liveResult.headToHead,
    }
  }

  return {
    schema_version: SCHEMA_VERSION,
    track: 'track1',
    cohort_ids: [...cohortSet].sort(),
    horizon_days: horizonDays,
    generated_at: opts.generatedAt ?? new Date().toISOString(),
    config: {
      perm_B: permB,
      bootstrap_B: bootstrapB,
      min_channel_n: minChannelN,
      view_rule_start: VIEW_RULE_START_ISO,
      min_views: MIN_ELIGIBLE_VIEWS,
      max_snapshot_lag_hours: 24,
      include_retrospective: includeRetrospective,
    },
    tiers: tiersReport,
  }
}

export interface ScoreTrack2Options {
  manifest: readonly Track2ManifestRow[]
  outcomes: readonly Track2OutcomeRow[]
  predictionsByEntrant: ReadonlyMap<string, readonly Track2PredictionRow[]>
  commitmentsByEntrant?: ReadonlyMap<string, CommitmentRecord>
  includeRetrospective?: boolean
  generatedAt?: string
}

export function scoreTrack2(opts: ScoreTrack2Options): Track2Leaderboard {
  const includeRetrospective = opts.includeRetrospective ?? false
  const outcomeByPair = new Map<string, Track2OutcomeRow>()
  for (const o of opts.outcomes) {
    outcomeByPair.set(o.pair_id, o)
  }

  const eligibleManifest = new Map<string, Track2ManifestRow>()
  for (const m of opts.manifest) {
    if (outcomeByPair.has(m.pair_id)) {
      eligibleManifest.set(m.pair_id, m)
    }
  }

  const commitmentInfoByEntrant = new Map<string, CommitmentSummary>()
  if (opts.commitmentsByEntrant) {
    for (const [entrantId, commitment] of opts.commitmentsByEntrant) {
      const preds = opts.predictionsByEntrant.get(entrantId) ?? []
      const verification = verifyTrack2Commitment({
        commitment,
        predictions: preds,
      })
      commitmentInfoByEntrant.set(
        entrantId,
        toCommitmentSummary(commitment, verification),
      )
    }
  }

  let rejectedHashMismatches = 0
  const livePreds = new Map<string, Map<string, Track2PredictionRow>>()
  const retroPreds = new Map<string, Map<string, Track2PredictionRow>>()
  const entrantTierMeta = new Map<string, EntrantTier>()

  for (const [entrantId, preds] of opts.predictionsByEntrant) {
    const map = new Map<string, Track2PredictionRow>()
    for (const p of preds) {
      const mRow = eligibleManifest.get(p.pair_id)
      if (!mRow) continue
      if (mRow.input_hash && p.input_hash && mRow.input_hash !== p.input_hash) {
        rejectedHashMismatches++
        continue
      }
      map.set(p.pair_id, p)
      entrantTierMeta.set(entrantId, p.entrant_tier)
    }
    if (map.size === 0) continue

    const comm = commitmentInfoByEntrant.get(entrantId)
    if (comm !== undefined && (!comm.valid || !comm.hash_valid)) {
      continue
    }
    const requireTrack2Commitments = Boolean(
      opts.commitmentsByEntrant && opts.commitmentsByEntrant.size > 0,
    )
    const isRetro =
      (requireTrack2Commitments && comm === undefined) ||
      (comm !== undefined && comm.status === 'RETROSPECTIVE')
    if (isRetro && !includeRetrospective) {
      retroPreds.set(entrantId, map)
    } else {
      livePreds.set(entrantId, map)
    }
  }

  const liveIds = [...livePreds.keys()].sort()
  const intersectedPairs =
    liveIds.length > 0
      ? [...eligibleManifest.keys()]
          .filter((pid) => liveIds.every((eid) => livePreds.get(eid)?.has(pid) ?? false))
          .sort()
      : []

  const buildSummary = (
    entrantId: string,
    predMap: Map<string, Track2PredictionRow>,
    pairIds: readonly string[],
  ): Track2EntrantSummary => {
    const items: Track2EvaluationItem[] = []
    const costs: number[] = []
    const latencies: number[] = []
    for (const pid of pairIds) {
      const mRow = eligibleManifest.get(pid)!
      const oRow = outcomeByPair.get(pid)!
      const pRow = predMap.get(pid)!
      items.push({
        predictedArm: pRow.predicted_arm,
        winnerArm: oRow.winner_arm,
        source: mRow.source,
        modality: mRow.modality,
      })
      if (pRow.cost_usd !== null) costs.push(pRow.cost_usd)
      latencies.push(pRow.latency_ms)
    }
    return {
      rank: 0,
      entrant_id: entrantId,
      entrant_tier: entrantTierMeta.get(entrantId)!,
      n_pre_intersection: predMap.size,
      n_final: pairIds.length,
      accuracy: track2Accuracy(items),
      efficiency: {
        mean_cost_usd: costs.length > 0 ? mean(costs) : null,
        median_latency_ms: latencies.length > 0 ? median(latencies) : 0,
        pareto_optimal: false,
      },
      commitment: commitmentInfoByEntrant.get(entrantId) ?? null,
    }
  }

  const entrants = liveIds.map((eid) =>
    buildSummary(eid, livePreds.get(eid)!, intersectedPairs),
  )

  entrants.sort((a, b) => {
    const accA = a.accuracy.overall.accuracy ?? -1
    const accB = b.accuracy.overall.accuracy ?? -1
    if (Math.abs(accB - accA) > 1e-12) return accB - accA
    return (a.efficiency.mean_cost_usd ?? Number.POSITIVE_INFINITY) - (b.efficiency.mean_cost_usd ?? Number.POSITIVE_INFINITY)
  })
  for (let i = 0; i < entrants.length; i++) {
    entrants[i]!.rank = i + 1
  }

  const frontier = paretoFrontierIds(
    entrants
      .filter((e) => e.accuracy.overall.accuracy !== null && e.efficiency.mean_cost_usd !== null)
      .map((e) => ({
        id: e.entrant_id,
        accuracy: e.accuracy.overall.accuracy!,
        costUsd: e.efficiency.mean_cost_usd!,
      })),
  )
  for (const e of entrants) {
    e.efficiency.pareto_optimal = frontier.has(e.entrant_id)
  }

  const retrospectiveEntrants = [...retroPreds.keys()].sort().map((eid) => {
    const map = retroPreds.get(eid)!
    return buildSummary(eid, map, [...map.keys()].sort())
  })

  return {
    schema_version: SCHEMA_VERSION,
    track: 'track2',
    generated_at: opts.generatedAt ?? new Date().toISOString(),
    pairs_in_manifest: opts.manifest.length,
    pairs_with_outcomes: eligibleManifest.size,
    pairs_intersected: intersectedPairs.length,
    rejected_hash_mismatches: rejectedHashMismatches,
    entrants,
    retrospective_entrants: retrospectiveEntrants,
  }
}

function pct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  return `${(v * 100).toFixed(1)}%`
}

function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  if (v === 0) return '$0.0000'
  if (v < 0.01) return `$${v.toFixed(5)}`
  return `$${v.toFixed(4)}`
}

export function formatLeaderboardMarkdown(board: LeaderboardOutput): string {
  const lines: string[] = []
  if (board.track === 'track1') {
    lines.push(`# yt-bench Track 1 Leaderboard (Day ${board.horizon_days})`)
    lines.push('')
    lines.push(
      `Cohorts: ${board.cohort_ids.join(', ') || 'none'} | Generated: ${board.generated_at} | Permutations: ${board.config.perm_B} | Bootstrap: ${board.config.bootstrap_B}`,
    )
    lines.push('')

    for (const tier of TRACK1_TIERS) {
      const report = board.tiers[tier]
      if (!report) continue
      lines.push(`## Tier: ${tier}`)
      lines.push('')
      lines.push(
        `Channels evaluated: ${report.channels_evaluated} | Intersected videos: ${report.total_intersected_videos} | Eligible videos: ${report.filter_summary.eligible_videos}/${report.filter_summary.manifest_videos}`,
      )
      lines.push('')
      lines.push(
        '| Rank | Entrant | Tier | Tau-b Acc (95% CI) | Ties-0.5 Acc | Top-20% 3x | Top-20% 5x | Top-20% Flop | Cost/Video | Latency | Pareto | Commitment |',
      )
      lines.push(
        '|---:|---|---|---:|---:|---:|---:|---:|---:|---:|:---:|---|',
      )
      for (const e of report.entrants) {
        const ci = `${pct(e.headline_accuracy_taub)} (${pct(e.accuracy_taub_ci95.lower)}-${pct(e.accuracy_taub_ci95.upper)})`
        const commLabel = e.commitment
          ? `${e.commitment.status} (${e.commitment.predictions_sha256.slice(0, 8)})`
          : 'UNCOMMITTED'
        lines.push(
          `| ${e.rank} | ${e.entrant_id} | ${e.entrant_tier} | ${ci} | ${pct(e.accuracy_ties_half)} | ${pct(e.decision_lift.top_quintile_3x_rate)} | ${pct(e.decision_lift.top_quintile_5x_rate)} | ${pct(e.decision_lift.top_quintile_flop_rate)} | ${usd(e.efficiency.mean_cost_usd)} | ${Math.round(e.efficiency.median_latency_ms)} ms | ${e.efficiency.pareto_optimal ? 'Yes' : 'No'} | ${commLabel} |`,
        )
      }
      lines.push('')

      const hasForecasting = report.entrants.some((e) => e.forecasting.nMae > 0)
      if (hasForecasting) {
        lines.push('### Forecasting Sub-Score')
        lines.push('')
        lines.push('| Entrant | Log-View MAE | 80% Pinball Loss | 80% Coverage | N |')
        lines.push('|---|---:|---:|---:|---:|')
        for (const e of report.entrants) {
          if (e.forecasting.nMae === 0 && e.forecasting.nInterval === 0) continue
          lines.push(
            `| ${e.entrant_id} | ${e.forecasting.logViewMae?.toFixed(3) ?? '—'} | ${e.forecasting.pinballLoss80?.toFixed(3) ?? '—'} | ${pct(e.forecasting.empiricalCoverage80)} | ${e.forecasting.nMae} |`,
          )
        }
        lines.push('')
      }

      if (report.head_to_head.length > 0) {
        lines.push('### Head-to-Head Comparisons')
        lines.push('')
        lines.push('| Entrant A | Entrant B | Wins A-B-T | Mean Delta Tau-b Acc | Wilcoxon p (two-sided) |')
        lines.push('|---|---|---:|---:|---:|')
        for (const h of report.head_to_head) {
          lines.push(
            `| ${h.entrant_a} | ${h.entrant_b} | ${h.wins_a}-${h.wins_b}-${h.ties} | ${(h.mean_delta_accuracy_taub * 100).toFixed(2)} pp | ${h.wilcoxon_p_two !== null ? h.wilcoxon_p_two.toFixed(4) : '—'} |`,
          )
        }
        lines.push('')
      }
    }
    return `${lines.join('\n')}\n`
  }

  // Track 2 Markdown report
  lines.push('# yt-bench Track 2 Leaderboard (Same-Video A/B Packaging)')
  lines.push('')
  lines.push(
    `Intersected pairs: ${board.pairs_intersected} / ${board.pairs_with_outcomes} resolved | Generated: ${board.generated_at}`,
  )
  lines.push('')
  lines.push(
    '| Rank | Entrant | Tier | Overall Acc (95% CI) | Weighted | Studio | Wayback | Rotations | Cost/Pair | Latency | Pareto |',
  )
  lines.push('|---:|---|---|---:|---:|---:|---:|---:|---:|---:|:---:|')
  for (const e of board.entrants) {
    const ov = e.accuracy.overall
    const ci = `${pct(ov.accuracy)} (${pct(ov.ciLower)}-${pct(ov.ciUpper)})`
    lines.push(
      `| ${e.rank} | ${e.entrant_id} | ${e.entrant_tier} | ${ci} | ${pct(e.accuracy.equalSourceWeightedAccuracy)} | ${pct(e.accuracy.bySource.studio.accuracy)} | ${pct(e.accuracy.bySource.wayback.accuracy)} | ${pct(e.accuracy.bySource.rotations.accuracy)} | ${usd(e.efficiency.mean_cost_usd)} | ${Math.round(e.efficiency.median_latency_ms)} ms | ${e.efficiency.pareto_optimal ? 'Yes' : 'No'} |`,
    )
  }
  lines.push('')
  return `${lines.join('\n')}\n`
}

function getAllFlags(args: readonly string[], name: string): string[] {
  const values: string[] = []
  const eqPrefix = `--${name}=`
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a.startsWith(eqPrefix)) {
      values.push(a.slice(eqPrefix.length))
    } else if (a === `--${name}` && i + 1 < args.length) {
      values.push(args[i + 1]!)
      i++
    }
  }
  return values
}

function getFlag(args: readonly string[], name: string): string | undefined {
  return getAllFlags(args, name)[0]
}

function expandFiles(paths: readonly string[], ext: string): string[] {
  const out: string[] = []
  for (const raw of paths) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const st = statSync(trimmed)
      if (st.isDirectory()) {
        for (const entry of readdirSync(trimmed).sort()) {
          if (entry.endsWith(ext)) out.push(join(trimmed, entry))
        }
      } else {
        out.push(trimmed)
      }
    }
  }
  return out
}

export function runScoreCli(argv: readonly string[]): number {
  const manifestPath = getFlag(argv, 'manifest')
  const outcomesPath = getFlag(argv, 'outcomes')
  const predictionFlags = getAllFlags(argv, 'predictions')
  const commitmentFlags = getAllFlags(argv, 'commitments')
  const outPath = getFlag(argv, 'out')
  const horizonFlag = (getFlag(argv, 'horizon') ?? 'd30').toLowerCase()
  const tierFlag = getFlag(argv, 'tier') ?? 'all'
  const permB = Number.parseInt(getFlag(argv, 'perm-b') ?? '10000', 10)
  const bootstrapB = Number.parseInt(getFlag(argv, 'bootstrap-b') ?? '1000', 10)
  const minChannelN = Number.parseInt(
    getFlag(argv, 'min-channel-n') ?? String(INTERIM_CHANNEL_MIN_N),
    10,
  )
  const seed = Number.parseInt(getFlag(argv, 'seed') ?? '20260824', 10)
  const includeRetrospective = argv.includes('--include-retrospective')

  if (!manifestPath || !outcomesPath || predictionFlags.length === 0) {
    console.error(
      'Usage:\n' +
        '  yt-bench score --manifest <path> --outcomes <path> --predictions <path|dir> [--horizon d7|d30|ab] [--tier T1_TITLE|T2_PACKAGE|T3_HOOK|all] [--commitments <path|dir>] [--out <dir|file.json>]',
    )
    return 1
  }

  const predFiles = expandFiles(predictionFlags, '.jsonl')
  if (predFiles.length === 0) {
    console.error('No prediction JSONL files found.')
    return 1
  }

  const commitmentsByEntrant = new Map<string, CommitmentRecord>()
  if (commitmentFlags.length > 0) {
    for (const cFile of expandFiles(commitmentFlags, '.json')) {
      const parsed = JSON.parse(readFileSync(cFile, 'utf8'))
      const validated = validateCommitmentRecord(parsed)
      if (!validated.ok) {
        console.error(
          `Invalid commitment file ${cFile}: ${validated.errors.map((e) => `${e.field}: ${e.message}`).join('; ')}`,
        )
        return 1
      }
      const key = validated.value.tier
        ? `${validated.value.entrant_id}|${validated.value.tier}`
        : validated.value.entrant_id
      commitmentsByEntrant.set(key, validated.value)
    }
  }

  let leaderboard: LeaderboardOutput

  if (horizonFlag === 'ab' || getFlag(argv, 'track') === 'track2') {
    const manifest = parseJsonl(
      readFileSync(manifestPath, 'utf8'),
      validateTrack2ManifestRow,
      manifestPath,
    )
    const outcomes = parseJsonl(
      readFileSync(outcomesPath, 'utf8'),
      validateTrack2OutcomeRow,
      outcomesPath,
    )
    const predictionsByEntrant = new Map<string, Track2PredictionRow[]>()
    for (const file of predFiles) {
      const rows = parseJsonl(
        readFileSync(file, 'utf8'),
        validateTrack2PredictionRow,
        file,
      )
      for (const row of rows) {
        const list = predictionsByEntrant.get(row.entrant_id) ?? []
        list.push(row)
        predictionsByEntrant.set(row.entrant_id, list)
      }
    }
    leaderboard = scoreTrack2({
      manifest,
      outcomes,
      predictionsByEntrant,
      commitmentsByEntrant:
        commitmentsByEntrant.size > 0 ? commitmentsByEntrant : undefined,
      includeRetrospective,
    })
  } else {
    if (horizonFlag !== 'd7' && horizonFlag !== 'd30') {
      console.error(`Unsupported --horizon "${horizonFlag}". Use d7, d30, or ab.`)
      return 1
    }
    const horizonDays: Track1Horizon = horizonFlag === 'd7' ? 7 : 30
    const manifest = parseJsonl(
      readFileSync(manifestPath, 'utf8'),
      validateTrack1ManifestRow,
      manifestPath,
    )
    const outcomes = parseJsonl(
      readFileSync(outcomesPath, 'utf8'),
      validateTrack1OutcomeRow,
      outcomesPath,
    )
    const predictionsByEntrant = new Map<string, Track1PredictionRow[]>()
    for (const file of predFiles) {
      const rows = parseJsonl(
        readFileSync(file, 'utf8'),
        validateTrack1PredictionRow,
        file,
      )
      for (const row of rows) {
        const list = predictionsByEntrant.get(row.entrant_id) ?? []
        list.push(row)
        predictionsByEntrant.set(row.entrant_id, list)
      }
    }

    let tiers: Track1Tier[] | undefined
    if (tierFlag !== 'all') {
      const requested = tierFlag.split(',').map((t) => t.trim()) as Track1Tier[]
      for (const t of requested) {
        if (!TRACK1_TIERS.includes(t)) {
          console.error(
            `Unknown tier "${t}". Expected one of: ${TRACK1_TIERS.join(', ')}, all`,
          )
          return 1
        }
      }
      tiers = requested
    }

    leaderboard = scoreTrack1({
      manifest,
      outcomes,
      predictionsByEntrant,
      commitmentsByEntrant:
        commitmentsByEntrant.size > 0 ? commitmentsByEntrant : undefined,
      horizonDays,
      tiers,
      permB,
      bootstrapB,
      minChannelN,
      seed,
      includeRetrospective,
      allowRetrospectiveSnapshots:
        argv.includes('--allow-retrospective-snapshots') || includeRetrospective,
    })
  }

  const jsonOutput = `${JSON.stringify(leaderboard, null, 2)}\n`
  const mdOutput = formatLeaderboardMarkdown(leaderboard)

  if (outPath) {
    let jsonFile: string
    let mdFile: string
    if (extname(outPath) === '.json') {
      jsonFile = outPath
      mdFile = join(dirname(outPath), `${basename(outPath, '.json')}.md`)
    } else {
      jsonFile = join(outPath, 'leaderboard.json')
      mdFile = join(outPath, 'report.md')
    }
    mkdirSync(dirname(jsonFile), { recursive: true })
    writeFileSync(jsonFile, jsonOutput, 'utf8')
    writeFileSync(mdFile, mdOutput, 'utf8')
    console.log(`Wrote leaderboard JSON to ${jsonFile}`)
    console.log(`Wrote Markdown report to ${mdFile}`)
  } else {
    process.stdout.write(jsonOutput)
  }

  return 0
}

if (import.meta.main) {
  process.exit(runScoreCli(process.argv.slice(2)))
}
