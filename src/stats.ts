import {
  TRACK2_MODALITIES,
  TRACK2_SOURCES,
  type Track2Arm,
  type Track2Modality,
  type Track2PredictedArm,
  type Track2Source,
} from './schema.ts'

// --- Pair counting and Kendall correlation ---

export interface PairCounts {
  concordant: number
  discordant: number
  tiedX: number
  tiedY: number
  tiedBoth: number
  total: number
}

export function countPairs(x: readonly number[], y: readonly number[]): PairCounts {
  if (x.length !== y.length) {
    throw new Error(`Vector length mismatch: x=${x.length}, y=${y.length}`)
  }
  const n = x.length
  let concordant = 0
  let discordant = 0
  let tiedX = 0
  let tiedY = 0
  let tiedBoth = 0

  for (let i = 0; i < n; i++) {
    const xi = x[i]!
    const yi = y[i]!
    for (let j = i + 1; j < n; j++) {
      const dx = xi - x[j]!
      const dy = yi - y[j]!
      if (dx === 0 && dy === 0) tiedBoth++
      else if (dx === 0) tiedX++
      else if (dy === 0) tiedY++
      else if (dx * dy > 0) concordant++
      else discordant++
    }
  }

  return {
    concordant,
    discordant,
    tiedX,
    tiedY,
    tiedBoth,
    total: (n * (n - 1)) / 2,
  }
}

/**
 * Kendall tau-b:
 *   tau_b = (C - D) / sqrt((C + D + T_x) * (C + D + T_y))
 * Pairs tied on both x and y are excluded from all terms.
 */
export function kendallTauB(x: readonly number[], y: readonly number[]): number {
  const { concordant: C, discordant: D, tiedX, tiedY } = countPairs(x, y)
  const den = Math.sqrt((C + D + tiedX) * (C + D + tiedY))
  if (den === 0) return 0
  return (C - D) / den
}

/** Headline pairwise accuracy: (1 + tau_b) / 2. */
export function kendallTauBAccuracy(x: readonly number[], y: readonly number[]): number {
  return (1 + kendallTauB(x, y)) / 2
}

/** Kendall tau-a: (C - D) / total. */
export function kendallTauA(x: readonly number[], y: readonly number[]): number {
  const { concordant: C, discordant: D, total } = countPairs(x, y)
  if (total === 0) return 0
  return (C - D) / total
}

/**
 * Conservative ties-as-0.5 pairwise accuracy: (C + 0.5 * T) / pairs.
 * Computed directly from pair counts so the (1 + tau_a) / 2 self-check exercises
 * an independent code path.
 */
export function pairwiseConcordanceTiesHalf(
  x: readonly number[],
  y: readonly number[],
): number {
  const { concordant: C, tiedX, tiedY, tiedBoth, total } = countPairs(x, y)
  if (total === 0) return 0.5
  return (C + 0.5 * (tiedX + tiedY + tiedBoth)) / total
}

/** Verifies the algebraic identity (1 + tau_a) / 2 == (C + 0.5 * T) / pairs. */
export function assertTauATiesHalfEquivalence(
  x: readonly number[],
  y: readonly number[],
  eps = 1e-12,
): void {
  const fromTauA = (1 + kendallTauA(x, y)) / 2
  const fromPairs = pairwiseConcordanceTiesHalf(x, y)
  if (Math.abs(fromTauA - fromPairs) > eps) {
    throw new Error(
      `Self-check failed: (1 + tau_a)/2 (${fromTauA}) !== ties-as-0.5 (${fromPairs})`,
    )
  }
}

// --- Deterministic PRNG ---

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Deterministic 32-bit FNV-1a hash for deriving seeds from channel IDs or handles. */
export function hashStringToSeed(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

// --- Seeded permutation test on tau-b ---

export interface PermutationTestResult {
  pOne: number
  pTwo: number
  observedTauB: number
  B: number
  seed: number
}

/**
 * Seeded permutation test on Kendall tau-b.
 * Shuffles the score vector while keeping its exact tie multiset and the outcome
 * vector fixed. Uses add-one correction so p is never 0.
 */
export function permutationTauBPValue(
  score: readonly number[],
  outcome: readonly number[],
  opts: { B?: number; seed?: number } = {},
): PermutationTestResult {
  if (score.length !== outcome.length) {
    throw new Error(`Vector length mismatch: score=${score.length}, outcome=${outcome.length}`)
  }
  const B = opts.B ?? 10000
  const seed = opts.seed ?? 42
  if (!Number.isInteger(B) || B < 1) {
    throw new Error(`Permutation count B must be a positive integer, got ${B}`)
  }

  const n = score.length
  const observedTauB = kendallTauB(score, outcome)
  if (n < 2) {
    return { pOne: 1, pTwo: 1, observedTauB, B, seed }
  }

  const rand = mulberry32(seed)
  const perm = score.slice()

  // The tau-b denominator is invariant under score permutations, so comparing
  // the (C - D) numerator gives exact equivalence with comparing tau-b directly.
  const numerator = (x: readonly number[]): number => {
    let cd = 0
    for (let i = 0; i < n; i++) {
      const xi = x[i]!
      const yi = outcome[i]!
      for (let j = i + 1; j < n; j++) {
        const dx = xi - x[j]!
        if (dx === 0) continue
        const dy = yi - outcome[j]!
        if (dy === 0) continue
        cd += dx * dy > 0 ? 1 : -1
      }
    }
    return cd
  }

  const observedNum = numerator(score)
  const absObserved = Math.abs(observedNum)
  let geCount = 0
  let absCount = 0

  for (let b = 0; b < B; b++) {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      const tmp = perm[i]!
      perm[i] = perm[j]!
      perm[j] = tmp
    }
    const num = numerator(perm)
    if (num >= observedNum) geCount++
    if (Math.abs(num) >= absObserved) absCount++
  }

  return {
    pOne: (1 + geCount) / (B + 1),
    pTwo: (1 + absCount) / (B + 1),
    observedTauB,
    B,
    seed,
  }
}

// --- Seeded channel-bootstrap 95% CI ---

export interface BootstrapCIResult {
  mean: number
  lower: number
  upper: number
  resamples: number
  seed: number
  confidence: number
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  let sum = 0
  for (let i = 0; i < values.length; i++) sum += values[i]!
  return sum / values.length
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]!
  return (sorted[mid - 1]! + sorted[mid]!) / 2
}

function quantileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN
  if (sorted.length === 1) return sorted[0]!
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]!
  const frac = pos - lo
  return sorted[lo]! + frac * (sorted[hi]! - sorted[lo]!)
}

/**
 * Seeded percentile bootstrap CI over channel-level metric values.
 * Resamples channels with replacement to preserve within-channel dependence.
 */
export function channelBootstrapCI(
  channelValues: readonly number[],
  opts: { resamples?: number; seed?: number; confidence?: number } = {},
): BootstrapCIResult {
  const resamples = opts.resamples ?? 1000
  const seed = opts.seed ?? 42
  const confidence = opts.confidence ?? 0.95

  if (channelValues.length === 0) {
    return {
      mean: Number.NaN,
      lower: Number.NaN,
      upper: Number.NaN,
      resamples,
      seed,
      confidence,
    }
  }
  const pointMean = mean(channelValues)
  if (channelValues.length === 1) {
    return {
      mean: pointMean,
      lower: pointMean,
      upper: pointMean,
      resamples,
      seed,
      confidence,
    }
  }

  const rand = mulberry32(seed)
  const k = channelValues.length
  const bootMeans = new Array<number>(resamples)

  for (let b = 0; b < resamples; b++) {
    let sum = 0
    for (let i = 0; i < k; i++) {
      const idx = Math.floor(rand() * k)
      sum += channelValues[idx]!
    }
    bootMeans[b] = sum / k
  }

  bootMeans.sort((a, b) => a - b)
  const alpha = 1 - confidence
  return {
    mean: pointMean,
    lower: quantileSorted(bootMeans, alpha / 2),
    upper: quantileSorted(bootMeans, 1 - alpha / 2),
    resamples,
    seed,
    confidence,
  }
}

// --- Creator decision lift ---

export const BREAKOUT_3X_REL = Math.log(3)
export const BREAKOUT_5X_REL = Math.log(5)
export const FLOP_HALF_REL = Math.log(0.5)

export interface CreatorDecisionLift {
  n: number
  topQuintileCount: number
  top_quintile_3x_rate: number
  top_quintile_5x_rate: number
  top_quintile_flop_rate: number
  base_3x_rate: number
  base_5x_rate: number
  base_flop_rate: number
}

/**
 * Computes top-20% predicted creator decision lift metrics.
 * Uses fractional boundary weighting when score ties span the 20% cut point so
 * results are deterministic and invariant to input order.
 */
export function creatorDecisionLift(
  scores: readonly number[],
  rels: readonly number[],
): CreatorDecisionLift {
  if (scores.length !== rels.length) {
    throw new Error(`Vector length mismatch: scores=${scores.length}, rels=${rels.length}`)
  }
  const n = scores.length
  if (n === 0) {
    return {
      n: 0,
      topQuintileCount: 0,
      top_quintile_3x_rate: 0,
      top_quintile_5x_rate: 0,
      top_quintile_flop_rate: 0,
      base_3x_rate: 0,
      base_5x_rate: 0,
      base_flop_rate: 0,
    }
  }

  let base3x = 0
  let base5x = 0
  let baseFlop = 0
  const items: Array<{ score: number; rel: number }> = []
  for (let i = 0; i < n; i++) {
    const rel = rels[i]!
    if (rel >= BREAKOUT_3X_REL) base3x++
    if (rel >= BREAKOUT_5X_REL) base5x++
    if (rel <= FLOP_HALF_REL) baseFlop++
    items.push({ score: scores[i]!, rel })
  }

  // Group by exact score descending for order-invariant tie handling.
  items.sort((a, b) => b.score - a.score)
  const k = Math.max(1, Math.ceil(n * 0.2))

  let remaining = k
  let idx = 0
  let w3x = 0
  let w5x = 0
  let wFlop = 0

  while (idx < n && remaining > 0) {
    const groupScore = items[idx]!.score
    let end = idx + 1
    while (end < n && items[end]!.score === groupScore) end++
    const groupSize = end - idx
    const weight = groupSize <= remaining ? 1 : remaining / groupSize

    for (let j = idx; j < end; j++) {
      const rel = items[j]!.rel
      if (rel >= BREAKOUT_3X_REL) w3x += weight
      if (rel >= BREAKOUT_5X_REL) w5x += weight
      if (rel <= FLOP_HALF_REL) wFlop += weight
    }

    remaining = Math.max(0, remaining - groupSize)
    idx = end
  }

  return {
    n,
    topQuintileCount: k,
    top_quintile_3x_rate: w3x / k,
    top_quintile_5x_rate: w5x / k,
    top_quintile_flop_rate: wFlop / k,
    base_3x_rate: base3x / n,
    base_5x_rate: base5x / n,
    base_flop_rate: baseFlop / n,
  }
}

// --- Optional forecasting metrics ---

export interface ForecastObservation {
  actualLogViews: number
  predictedLogViews: number | null
  lo80: number | null
  hi80: number | null
}

export interface ForecastingMetrics {
  nMae: number
  nInterval: number
  logViewMae: number | null
  pinballLoss80: number | null
  empiricalCoverage80: number | null
}

export function pinballLoss(actual: number, quantilePred: number, tau: number): number {
  const diff = actual - quantilePred
  return diff >= 0 ? tau * diff : (tau - 1) * diff
}

/**
 * Computes optional log-view MAE, 80% central interval pinball loss (tau=0.1 and
 * tau=0.9), and empirical 80% interval coverage.
 */
export function forecastingMetrics(
  rows: readonly ForecastObservation[],
): ForecastingMetrics {
  let maeSum = 0
  let nMae = 0
  let pinballSum = 0
  let coveredCount = 0
  let nInterval = 0

  for (const row of rows) {
    if (row.predictedLogViews !== null && Number.isFinite(row.predictedLogViews)) {
      maeSum += Math.abs(row.actualLogViews - row.predictedLogViews)
      nMae++
    }
    if (
      row.lo80 !== null &&
      row.hi80 !== null &&
      Number.isFinite(row.lo80) &&
      Number.isFinite(row.hi80)
    ) {
      const lossLo = pinballLoss(row.actualLogViews, row.lo80, 0.1)
      const lossHi = pinballLoss(row.actualLogViews, row.hi80, 0.9)
      pinballSum += 0.5 * (lossLo + lossHi)
      if (row.actualLogViews >= row.lo80 && row.actualLogViews <= row.hi80) {
        coveredCount++
      }
      nInterval++
    }
  }

  return {
    nMae,
    nInterval,
    logViewMae: nMae > 0 ? maeSum / nMae : null,
    pinballLoss80: nInterval > 0 ? pinballSum / nInterval : null,
    empiricalCoverage80: nInterval > 0 ? coveredCount / nInterval : null,
  }
}

// --- Track 2 binary accuracy + Wilson 95% CI ---

export interface WilsonScoreResult {
  n: number
  successes: number
  ties: number
  accuracy: number | null
  ciLower: number | null
  ciUpper: number | null
}

export const Z_95 = 1.959963984540054

export function wilsonInterval(
  successes: number,
  n: number,
  z = Z_95,
): { rate: number | null; lower: number | null; upper: number | null } {
  if (n <= 0) return { rate: null, lower: null, upper: null }
  const p = Math.min(1, Math.max(0, successes / n))
  const z2 = z * z
  const denom = 1 + z2 / n
  const center = (p + z2 / (2 * n)) / denom
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))
  return {
    rate: p,
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
  }
}

export interface Track2EvaluationItem {
  predictedArm: Track2PredictedArm
  winnerArm: Track2Arm
  source: Track2Source
  modality: Track2Modality
}

export interface Track2AccuracySummary {
  overall: WilsonScoreResult
  equalSourceWeightedAccuracy: number | null
  bySource: Record<Track2Source, WilsonScoreResult>
  byModality: Record<Track2Modality, WilsonScoreResult>
}

function summarizeTrack2Group(items: readonly Track2EvaluationItem[]): WilsonScoreResult {
  const n = items.length
  let successes = 0
  let ties = 0
  for (const item of items) {
    if (item.predictedArm === 'tie') {
      successes += 0.5
      ties++
    } else if (item.predictedArm === item.winnerArm) {
      successes += 1
    }
  }
  const w = wilsonInterval(successes, n)
  return {
    n,
    successes,
    ties,
    accuracy: w.rate,
    ciLower: w.lower,
    ciUpper: w.upper,
  }
}

export function track2Accuracy(
  items: readonly Track2EvaluationItem[],
): Track2AccuracySummary {
  const overall = summarizeTrack2Group(items)

  const bySource = {} as Record<Track2Source, WilsonScoreResult>
  const presentSourceAccuracies: number[] = []
  for (const src of TRACK2_SOURCES) {
    const subset = items.filter((item) => item.source === src)
    const summary = summarizeTrack2Group(subset)
    bySource[src] = summary
    if (summary.accuracy !== null) {
      presentSourceAccuracies.push(summary.accuracy)
    }
  }

  const byModality = {} as Record<Track2Modality, WilsonScoreResult>
  for (const mod of TRACK2_MODALITIES) {
    const subset = items.filter((item) => item.modality === mod)
    byModality[mod] = summarizeTrack2Group(subset)
  }

  return {
    overall,
    equalSourceWeightedAccuracy:
      presentSourceAccuracies.length > 0 ? mean(presentSourceAccuracies) : null,
    bySource,
    byModality,
  }
}

// --- Pareto efficiency frontier ---

export interface ParetoInput {
  id: string
  accuracy: number
  costUsd: number
}

/**
 * Returns IDs on the accuracy-vs-cost Pareto frontier (higher accuracy, lower cost).
 * Point A dominates point B if A.accuracy >= B.accuracy, A.costUsd <= B.costUsd,
 * and at least one inequality is strict.
 */
export function paretoFrontierIds(points: readonly ParetoInput[]): Set<string> {
  const frontier = new Set<string>()
  for (const candidate of points) {
    let dominated = false
    for (const other of points) {
      if (other.id === candidate.id) continue
      const noWorse =
        other.accuracy >= candidate.accuracy && other.costUsd <= candidate.costUsd
      const strictlyBetter =
        other.accuracy > candidate.accuracy || other.costUsd < candidate.costUsd
      if (noWorse && strictlyBetter) {
        dominated = true
        break
      }
    }
    if (!dominated) frontier.add(candidate.id)
  }
  return frontier
}

// --- Wilcoxon signed-rank (exact for n <= 20, continuity-corrected normal approx for n > 20) ---

function erfc(x: number): number {
  const z = Math.abs(x)
  const t = 1 / (1 + 0.5 * z)
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t *
                                  (1.48851587 +
                                    t * (-0.82215223 + t * 0.17087277)))))))),
    )
  return x >= 0 ? ans : 2 - ans
}

export function wilcoxonSignedRankExact(
  diffs: readonly number[],
): { W: number; pTwo: number } | null {
  const nz = diffs.filter((d) => d !== 0)
  const n = nz.length
  if (n < 3) return null

  const ranks = rankAbs(nz)
  let W = 0
  for (let i = 0; i < n; i++) {
    if (nz[i]! > 0) W += ranks[i]!
  }

  const totalSum = ranks.reduce((a, b) => a + b, 0)
  const expected = totalSum / 2

  if (n <= 20) {
    const counts = new Map<number, number>()
    const patterns = 1 << n
    for (let mask = 0; mask < patterns; mask++) {
      let w = 0
      for (let i = 0; i < n; i++) {
        if (mask & (1 << i)) w += ranks[i]!
      }
      counts.set(w, (counts.get(w) ?? 0) + 1)
    }

    const dev = Math.abs(W - expected)
    let extreme = 0
    for (const [w, c] of counts) {
      if (Math.abs(w - expected) >= dev - 1e-9) extreme += c
    }
    return { W, pTwo: extreme / patterns }
  }

  // Tie-adjusted variance for large-n continuity-corrected normal approximation:
  // Var(W) = sum(rank_i^2) / 4
  const variance = ranks.reduce((acc, r) => acc + r * r, 0) / 4
  if (variance <= 0) return { W, pTwo: 1 }
  const dev = Math.max(0, Math.abs(W - expected) - 0.5)
  const z = dev / Math.sqrt(variance)
  const pTwo = Math.min(1, Math.max(0, erfc(z / Math.SQRT2)))
  return { W, pTwo }
}

function rankAbs(values: readonly number[]): number[] {
  const indexed = values.map((v, i) => ({ v: Math.abs(v), i }))
  indexed.sort((a, b) => a.v - b.v)
  const ranks = new Array<number>(values.length)
  let i = 0
  while (i < indexed.length) {
    let j = i
    while (j < indexed.length && indexed[j]!.v === indexed[i]!.v) j++
    const avgRank = (i + j - 1) / 2 + 1
    for (let k = i; k < j; k++) ranks[indexed[k]!.i] = avgRank
    i = j
  }
  return ranks
}

export function spearmanRho(
  x: readonly number[],
  y: readonly number[],
): { rho: number; pValue: number } | null {
  if (x.length !== y.length) return null
  const n = x.length
  if (n < 3) return null

  const rankX = computeRanks(x)
  const rankY = computeRanks(y)

  let sumX = 0
  let sumY = 0
  let sumXY = 0
  let sumX2 = 0
  let sumY2 = 0
  for (let i = 0; i < n; i++) {
    const rx = rankX[i]!
    const ry = rankY[i]!
    sumX += rx
    sumY += ry
    sumXY += rx * ry
    sumX2 += rx * rx
    sumY2 += ry * ry
  }

  const num = n * sumXY - sumX * sumY
  const den = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY))
  if (den === 0) return { rho: 0, pValue: 1 }

  const rho = num / den
  if (Math.abs(rho) >= 1) return { rho, pValue: 0 }
  const t = rho * Math.sqrt((n - 2) / (1 - rho * rho))
  const pValue = tDistTwoTailP(t, n - 2)
  return { rho, pValue }
}

function computeRanks(values: readonly number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i }))
  indexed.sort((a, b) => a.v - b.v)
  const ranks = new Array<number>(values.length)
  let i = 0
  while (i < indexed.length) {
    let j = i
    while (j < indexed.length && indexed[j]!.v === indexed[i]!.v) j++
    const avgRank = (i + j - 1) / 2 + 1
    for (let k = i; k < j; k++) ranks[indexed[k]!.i] = avgRank
    i = j
  }
  return ranks
}

function tDistTwoTailP(t: number, df: number): number {
  const x = df / (df + t * t)
  return regularizedBeta(x, df / 2, 0.5)
}

function regularizedBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const lnBeta = lnGamma(a) + lnGamma(b) - lnGamma(a + b)
  const front = Math.exp(Math.log(x) * a + Math.log(1 - x) * b - lnBeta)
  if (x < (a + 1) / (a + b + 2)) {
    return (front * betaCF(x, a, b)) / a
  }
  return 1 - (front * betaCF(1 - x, b, a)) / b
}

function betaCF(x: number, a: number, b: number): number {
  const maxIter = 200
  const eps = 1e-14
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < 1e-30) d = 1e-30
  d = 1 / d
  let h = d
  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < 1e-30) d = 1e-30
    c = 1 + aa / c
    if (Math.abs(c) < 1e-30) c = 1e-30
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < 1e-30) d = 1e-30
    c = 1 + aa / c
    if (Math.abs(c) < 1e-30) c = 1e-30
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < eps) break
  }
  return h
}

function lnGamma(z: number): number {
  const g = 7
  const coef = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ]
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z)
  }
  z -= 1
  let x = coef[0]!
  for (let i = 1; i < g + 2; i++) {
    x += coef[i]! / (z + i)
  }
  const t = z + g + 0.5
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x)
}
