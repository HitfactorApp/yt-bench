import { describe, expect, test } from 'bun:test'
import {
  assertTauATiesHalfEquivalence,
  channelBootstrapCI,
  countPairs,
  creatorDecisionLift,
  forecastingMetrics,
  hashStringToSeed,
  kendallTauA,
  kendallTauB,
  kendallTauBAccuracy,
  pairwiseConcordanceTiesHalf,
  paretoFrontierIds,
  permutationTauBPValue,
  pinballLoss,
  spearmanRho,
  track2Accuracy,
  wilcoxonSignedRankExact,
  wilsonInterval,
} from '../src/stats.ts'

describe('Kendall tau-b, tau-a, and ties-as-0.5', () => {
  test('perfect positive and negative rankings', () => {
    const x = [1, 2, 3, 4, 5]
    const y = [10, 20, 30, 40, 50]
    expect(kendallTauB(x, y)).toBeCloseTo(1, 12)
    expect(kendallTauBAccuracy(x, y)).toBeCloseTo(1, 12)
    expect(kendallTauA(x, y)).toBeCloseTo(1, 12)
    expect(pairwiseConcordanceTiesHalf(x, y)).toBeCloseTo(1, 12)

    const yRev = [50, 40, 30, 20, 10]
    expect(kendallTauB(x, yRev)).toBeCloseTo(-1, 12)
    expect(kendallTauBAccuracy(x, yRev)).toBeCloseTo(0, 12)
    expect(pairwiseConcordanceTiesHalf(x, yRev)).toBeCloseTo(0, 12)
  })

  test('heavy ties: tau-b normalizes tie mass while ties-as-0.5 equals (1+tau_a)/2', () => {
    // Coarse 1-5 scorer with heavy ties on 1 and 5, perfectly separating low vs high outcomes
    const scores = [1, 1, 1, 1, 5, 5, 5, 5]
    const outcomes = [-1.2, -0.9, -0.7, -0.5, 0.5, 0.8, 1.1, 1.5]
    const counts = countPairs(scores, outcomes)
    expect(counts.concordant).toBe(16)
    expect(counts.discordant).toBe(0)
    expect(counts.tiedX).toBe(12)
    expect(counts.tiedY).toBe(0)
    expect(counts.total).toBe(28)

    // tau_a = 16 / 28, so ties-as-0.5 = (16 + 0.5*12) / 28 = 22/28
    expect(pairwiseConcordanceTiesHalf(scores, outcomes)).toBeCloseTo(22 / 28, 12)
    expect((1 + kendallTauA(scores, outcomes)) / 2).toBeCloseTo(22 / 28, 12)
    expect(() => assertTauATiesHalfEquivalence(scores, outcomes)).not.toThrow()

    // tau_b = 16 / sqrt(28 * 16) = sqrt(16 / 28) > tau_a
    const expectedTauB = 16 / Math.sqrt(28 * 16)
    expect(kendallTauB(scores, outcomes)).toBeCloseTo(expectedTauB, 12)
    expect(kendallTauBAccuracy(scores, outcomes)).toBeGreaterThan(
      pairwiseConcordanceTiesHalf(scores, outcomes),
    )
  })

  test('constant scores return tau_b=0 and ties-as-0.5=0.5', () => {
    const scores = [3, 3, 3, 3, 3]
    const outcomes = [1, 2, 3, 4, 5]
    expect(kendallTauB(scores, outcomes)).toBe(0)
    expect(kendallTauBAccuracy(scores, outcomes)).toBe(0.5)
    expect(pairwiseConcordanceTiesHalf(scores, outcomes)).toBe(0.5)
    assertTauATiesHalfEquivalence(scores, outcomes)
  })
})

describe('Seeded permutation test', () => {
  test('is deterministic for the same seed and detects strong positive signal', () => {
    const scores = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    const outcomes = [0.1, 0.2, 0.25, 0.4, 0.35, 0.6, 0.7, 0.85, 0.9, 1.0, 1.2, 1.4]
    const seed = hashStringToSeed('channel-a')
    const r1 = permutationTauBPValue(scores, outcomes, { B: 1000, seed })
    const r2 = permutationTauBPValue(scores, outcomes, { B: 1000, seed })

    expect(r1).toEqual(r2)
    expect(r1.pOne).toBeLessThan(0.01)
    expect(r1.pTwo).toBeLessThan(0.01)
    expect(r1.pOne).toBeGreaterThan(0)
  })

  test('anti-predictive scores yield high one-sided p and low two-sided p', () => {
    const scores = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
    const outcomes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    const res = permutationTauBPValue(scores, outcomes, { B: 500, seed: 99 })
    expect(res.observedTauB).toBeCloseTo(-1, 12)
    expect(res.pOne).toBeGreaterThan(0.95)
    expect(res.pTwo).toBeLessThan(0.01)
  })

  test('constant scores return pOne=1 and pTwo=1', () => {
    const res = permutationTauBPValue([5, 5, 5, 5, 5], [1, 2, 3, 4, 5], {
      B: 200,
      seed: 7,
    })
    expect(res.pOne).toBe(1)
    expect(res.pTwo).toBe(1)
  })
})

describe('Channel bootstrap 95% CI', () => {
  test('deterministic and bounds bracket the sample mean', () => {
    const vals = [0.62, 0.68, 0.71, 0.75, 0.79, 0.84]
    const ci1 = channelBootstrapCI(vals, { resamples: 1000, seed: 1234 })
    const ci2 = channelBootstrapCI(vals, { resamples: 1000, seed: 1234 })
    expect(ci1).toEqual(ci2)
    expect(ci1.lower).toBeLessThan(ci1.mean)
    expect(ci1.upper).toBeGreaterThan(ci1.mean)
    expect(ci1.lower).toBeGreaterThanOrEqual(0.62)
    expect(ci1.upper).toBeLessThanOrEqual(0.84)
  })
})

describe('Creator decision lift', () => {
  test('computes exact top-quintile 3x, 5x, and flop rates', () => {
    // 10 videos -> top quintile k = 2 (highest scores: 10 and 9)
    const scores = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
    const rels = [
      Math.log(6), // >= 5x & >= 3x
      Math.log(3.5), // >= 3x, < 5x
      0.2,
      0.1,
      0.0,
      -0.1,
      -0.2,
      Math.log(0.4), // flop
      Math.log(0.3), // flop
      Math.log(0.2), // flop
    ]
    const lift = creatorDecisionLift(scores, rels)
    expect(lift.topQuintileCount).toBe(2)
    expect(lift.top_quintile_3x_rate).toBeCloseTo(1.0, 12)
    expect(lift.top_quintile_5x_rate).toBeCloseTo(0.5, 12)
    expect(lift.top_quintile_flop_rate).toBeCloseTo(0.0, 12)
  })

  test('is invariant to input order when score ties cross the 20% boundary', () => {
    const scoresA = [5, 5, 5, 5, 1, 1, 1, 1, 1, 1]
    const relsA = [Math.log(4), Math.log(0.4), 0, Math.log(6), 0, 0, 0, 0, 0, 0]
    const scoresB = [5, 5, 5, 5, 1, 1, 1, 1, 1, 1]
    const relsB = [0, Math.log(6), Math.log(4), Math.log(0.4), 0, 0, 0, 0, 0, 0]

    const liftA = creatorDecisionLift(scoresA, relsA)
    const liftB = creatorDecisionLift(scoresB, relsB)
    expect(liftA.top_quintile_3x_rate).toBeCloseTo(0.5, 12)
    expect(liftA.top_quintile_5x_rate).toBeCloseTo(0.25, 12)
    expect(liftA.top_quintile_flop_rate).toBeCloseTo(0.25, 12)
    expect(liftA).toEqual(liftB)
  })
})

describe('Forecasting metrics', () => {
  test('computes log-view MAE, 80% interval pinball loss, and coverage', () => {
    const rows = [
      { actualLogViews: 10.0, predictedLogViews: 10.2, lo80: 9.5, hi80: 10.5 }, // covered
      { actualLogViews: 11.0, predictedLogViews: 10.6, lo80: 9.8, hi80: 10.8 }, // above hi80 by 0.2
      { actualLogViews: 9.0, predictedLogViews: null, lo80: null, hi80: null },
    ]
    const m = forecastingMetrics(rows)
    expect(m.nMae).toBe(2)
    expect(m.nInterval).toBe(2)
    expect(m.logViewMae).toBeCloseTo((0.2 + 0.4) / 2, 12)
    expect(m.empiricalCoverage80).toBeCloseTo(0.5, 12)

    const p0 = 0.5 * (pinballLoss(10.0, 9.5, 0.1) + pinballLoss(10.0, 10.5, 0.9))
    const p1 = 0.5 * (pinballLoss(11.0, 9.8, 0.1) + pinballLoss(11.0, 10.8, 0.9))
    expect(m.pinballLoss80).toBeCloseTo((p0 + p1) / 2, 12)
  })
})

describe('Track 2 accuracy and Wilson 95% CIs', () => {
  test('applies symmetric 0.5 tie credit and separates source & modality', () => {
    const items = [
      { predictedArm: 'a' as const, winnerArm: 'a' as const, source: 'studio' as const, modality: 'thumbnail' as const },
      { predictedArm: 'tie' as const, winnerArm: 'b' as const, source: 'studio' as const, modality: 'thumbnail' as const },
      { predictedArm: 'b' as const, winnerArm: 'b' as const, source: 'wayback' as const, modality: 'title' as const },
      { predictedArm: 'a' as const, winnerArm: 'b' as const, source: 'wayback' as const, modality: 'title' as const },
      { predictedArm: 'b' as const, winnerArm: 'b' as const, source: 'rotations' as const, modality: 'both' as const },
    ]
    const res = track2Accuracy(items)
    // Successes: 1 + 0.5 + 1 + 0 + 1 = 3.5 / 5 = 0.70
    expect(res.overall.n).toBe(5)
    expect(res.overall.ties).toBe(1)
    expect(res.overall.accuracy).toBeCloseTo(0.7, 12)
    expect(res.bySource.studio.accuracy).toBeCloseTo(0.75, 12)
    expect(res.bySource.wayback.accuracy).toBeCloseTo(0.5, 12)
    expect(res.bySource.rotations.accuracy).toBeCloseTo(1.0, 12)
    expect(res.equalSourceWeightedAccuracy).toBeCloseTo((0.75 + 0.5 + 1.0) / 3, 12)

    const w = wilsonInterval(3.5, 5)
    expect(w.lower!).toBeGreaterThan(0)
    expect(w.lower!).toBeLessThan(0.7)
    expect(w.upper!).toBeGreaterThan(0.7)
    expect(w.upper!).toBeLessThanOrEqual(1)
  })
})

describe('Wilcoxon, Spearman, and Pareto frontier', () => {
  test('Wilcoxon exact test, large-n approximation (n=50), and Spearman rho', () => {
    const w = wilcoxonSignedRankExact([0.1, 0.12, 0.08, 0.15, 0.09, 0.11])
    expect(w).not.toBeNull()
    expect(w!.pTwo).toBeCloseTo(2 / 64, 12)

    const w50 = wilcoxonSignedRankExact(Array.from({ length: 50 }, (_, i) => (i + 1) * 0.01))
    expect(w50).not.toBeNull()
    expect(w50!.pTwo).toBeLessThan(0.001)

    const sp = spearmanRho([1, 2, 3, 4, 5], [2, 4, 6, 8, 10])
    expect(sp).not.toBeNull()
    expect(sp!.rho).toBeCloseTo(1, 12)
  })

  test('Pareto frontier keeps non-dominated accuracy-vs-cost entrants', () => {
    const ids = paretoFrontierIds([
      { id: 'cheap-weak', accuracy: 0.6, costUsd: 0.001 },
      { id: 'mid-dominated', accuracy: 0.65, costUsd: 0.02 },
      { id: 'cheap-strong', accuracy: 0.75, costUsd: 0.005 },
      { id: 'expensive-best', accuracy: 0.82, costUsd: 0.03 },
    ])
    expect(ids.has('cheap-weak')).toBe(true)
    expect(ids.has('cheap-strong')).toBe(true)
    expect(ids.has('expensive-best')).toBe(true)
    expect(ids.has('mid-dominated')).toBe(false)
  })
})
