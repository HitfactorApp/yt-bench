#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  SCHEMA_VERSION,
  canonicalJson,
  parseJsonl,
  sha256Hex,
  validateCommitmentRecord,
  validateTrack1ManifestRow,
  validateTrack1PredictionRow,
  validateTrack2PredictionRow,
  type CommitmentRecord,
  type CommitmentStatus,
  type Track1ManifestRow,
  type Track1PredictionRow,
  type Track1Tier,
  type Track2PredictionRow,
} from './schema.ts'

export const COMMITMENT_WINDOW_HOURS = 72
export const COMMITMENT_WINDOW_MS = COMMITMENT_WINDOW_HOURS * 60 * 60 * 1000

function compareStrings(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function sortTrack1Predictions(
  rows: readonly Track1PredictionRow[],
): Track1PredictionRow[] {
  return rows.slice().sort((a, b) => {
    return (
      compareStrings(a.video_id, b.video_id) ||
      compareStrings(a.tier, b.tier) ||
      compareStrings(a.entrant_id, b.entrant_id) ||
      compareStrings(a.cohort_id, b.cohort_id)
    )
  })
}

export function sortTrack2Predictions(
  rows: readonly Track2PredictionRow[],
): Track2PredictionRow[] {
  return rows.slice().sort((a, b) => {
    return (
      compareStrings(a.pair_id, b.pair_id) ||
      compareStrings(a.entrant_id, b.entrant_id)
    )
  })
}

export function computeTrack1PredictionsSha256(
  rows: readonly Track1PredictionRow[],
): string {
  const sorted = sortTrack1Predictions(rows)
  const canonicalPayload =
    sorted.length === 0 ? '' : `${sorted.map((r) => canonicalJson(r)).join('\n')}\n`
  return sha256Hex(canonicalPayload)
}

export function computeTrack2PredictionsSha256(
  rows: readonly Track2PredictionRow[],
): string {
  const sorted = sortTrack2Predictions(rows)
  const canonicalPayload =
    sorted.length === 0 ? '' : `${sorted.map((r) => canonicalJson(r)).join('\n')}\n`
  return sha256Hex(canonicalPayload)
}

export function findEarliestPublishedAt(
  manifest: readonly Track1ManifestRow[],
): string | null {
  if (manifest.length === 0) return null
  let minMs = Number.POSITIVE_INFINITY
  let minIso: string | null = null
  for (const row of manifest) {
    const ms = Date.parse(row.published_at)
    if (!Number.isNaN(ms) && ms < minMs) {
      minMs = ms
      minIso = row.published_at
    }
  }
  return minIso
}

export interface WindowCheckResult {
  forwardValid: boolean
  status: CommitmentStatus
  earliestPublishedAt: string | null
  deadlineAt: string | null
  hoursAfterEarliestPublish: number | null
}

const DAY_7_MS = 7 * 24 * 60 * 60 * 1000
const COHORT_CLOSE_GRACE_MS = 48 * 60 * 60 * 1000
const GIT_CLOCK_SKEW_MS = 5 * 60 * 1000

export function findLatestPublishedAt(
  manifest: readonly Pick<Track1ManifestRow, 'published_at'>[],
): string | null {
  let latestMs = Number.NEGATIVE_INFINITY
  for (const row of manifest) {
    const ms = Date.parse(row.published_at)
    if (!Number.isNaN(ms) && ms > latestMs) latestMs = ms
  }
  return Number.isFinite(latestMs) ? new Date(latestMs).toISOString() : null
}

export function evaluateCommitmentWindow(
  committedAtIso: string,
  earliestPublishedAtIso: string | null,
  latestPublishedAtIso?: string | null,
): WindowCheckResult {
  const committedMs = Date.parse(committedAtIso)
  if (Number.isNaN(committedMs) || !earliestPublishedAtIso) {
    return {
      forwardValid: false,
      status: 'RETROSPECTIVE',
      earliestPublishedAt: earliestPublishedAtIso,
      deadlineAt: null,
      hoursAfterEarliestPublish: null,
    }
  }
  const earliestMs = Date.parse(earliestPublishedAtIso)
  if (Number.isNaN(earliestMs)) {
    return {
      forwardValid: false,
      status: 'RETROSPECTIVE',
      earliestPublishedAt: earliestPublishedAtIso,
      deadlineAt: null,
      hoursAfterEarliestPublish: null,
    }
  }

  // Short cohorts (span <= 72h): commit within earliest_published_at + 72h.
  // Multi-day cohorts (span > 72h, e.g. 5-day workweek): commit within latest + 48h,
  // strictly before earliest_published_at + 7d so no Day 7 outcome can exist yet.
  const latestMs = latestPublishedAtIso ? Date.parse(latestPublishedAtIso) : Number.NaN
  const spanMs = Number.isFinite(latestMs) && latestMs > earliestMs ? latestMs - earliestMs : 0
  const deadlineMs =
    spanMs > COMMITMENT_WINDOW_MS
      ? Math.min(latestMs + COHORT_CLOSE_GRACE_MS, earliestMs + DAY_7_MS - 1000)
      : earliestMs + COMMITMENT_WINDOW_MS
  const forwardValid = committedMs <= deadlineMs
  return {
    forwardValid,
    status: forwardValid ? 'FORWARD_VALID' : 'RETROSPECTIVE',
    earliestPublishedAt: new Date(earliestMs).toISOString(),
    deadlineAt: new Date(deadlineMs).toISOString(),
    hoursAfterEarliestPublish: (committedMs - earliestMs) / (60 * 60 * 1000),
  }
}

export interface CreateTrack1CommitmentOptions {
  predictions: readonly Track1PredictionRow[]
  manifest: readonly Track1ManifestRow[]
  committedAt?: string
  modelVersion?: string
  gitCommit?: string
  notes?: string
}

export function createTrack1Commitment(
  opts: CreateTrack1CommitmentOptions,
): CommitmentRecord {
  if (opts.predictions.length === 0) {
    throw new Error('Cannot create a commitment for an empty prediction list.')
  }
  const first = opts.predictions[0]!
  const entrantIds = new Set(opts.predictions.map((p) => p.entrant_id))
  if (entrantIds.size !== 1) {
    throw new Error(
      `Commitment must cover a single entrant_id, found: ${[...entrantIds].join(', ')}`,
    )
  }
  const cohortIds = new Set(opts.predictions.map((p) => p.cohort_id))
  if (cohortIds.size !== 1) {
    throw new Error(
      `Commitment must cover a single cohort_id, found: ${[...cohortIds].join(', ')}`,
    )
  }
  const tiers = new Set<Track1Tier>(opts.predictions.map((p) => p.tier))
  const tier: Track1Tier | null = tiers.size === 1 ? [...tiers][0]! : null

  const committedAt = opts.committedAt ?? new Date().toISOString()
  const earliestPublishedAt = findEarliestPublishedAt(opts.manifest)
  const latestPublishedAt = findLatestPublishedAt(opts.manifest)
  const windowCheck = evaluateCommitmentWindow(
    committedAt,
    earliestPublishedAt,
    latestPublishedAt,
  )
  const predictionsSha256 = computeTrack1PredictionsSha256(opts.predictions)

  return {
    schema_version: SCHEMA_VERSION,
    cohort_id: first.cohort_id,
    entrant_id: first.entrant_id,
    entrant_tier: first.entrant_tier,
    track: 'track1',
    tier,
    predictions_sha256: predictionsSha256,
    prediction_count: opts.predictions.length,
    committed_at: committedAt,
    earliest_published_at: windowCheck.earliestPublishedAt,
    status: windowCheck.status,
    ...(opts.modelVersion ? { model_version: opts.modelVersion } : {}),
    ...(opts.gitCommit ? { git_commit: opts.gitCommit } : {}),
    ...(opts.notes ? { notes: opts.notes } : {}),
  }
}

export interface CreateTrack2CommitmentOptions {
  predictions: readonly Track2PredictionRow[]
  cohortId?: string
  committedAt?: string
  modelVersion?: string
  gitCommit?: string
  notes?: string
}

export function createTrack2Commitment(
  opts: CreateTrack2CommitmentOptions,
): CommitmentRecord {
  if (opts.predictions.length === 0) {
    throw new Error('Cannot create a commitment for an empty Track 2 prediction list.')
  }
  const first = opts.predictions[0]!
  const entrantIds = new Set(opts.predictions.map((p) => p.entrant_id))
  if (entrantIds.size !== 1) {
    throw new Error(
      `Commitment must cover a single entrant_id, found: ${[...entrantIds].join(', ')}`,
    )
  }
  const committedAt = opts.committedAt ?? new Date().toISOString()
  return {
    schema_version: SCHEMA_VERSION,
    cohort_id: opts.cohortId ?? first.cohort_id ?? 'track2-ab',
    entrant_id: first.entrant_id,
    entrant_tier: first.entrant_tier,
    track: 'track2',
    tier: null,
    predictions_sha256: computeTrack2PredictionsSha256(opts.predictions),
    prediction_count: opts.predictions.length,
    committed_at: committedAt,
    earliest_published_at: null,
    status: 'FORWARD_VALID',
    ...(opts.modelVersion ? { model_version: opts.modelVersion } : {}),
    ...(opts.gitCommit ? { git_commit: opts.gitCommit } : {}),
    ...(opts.notes ? { notes: opts.notes } : {}),
  }
}

export interface CommitmentVerificationResult {
  valid: boolean
  hashValid: boolean
  forwardValid: boolean
  status: CommitmentStatus
  computedSha256: string
  expectedSha256: string
  earliestPublishedAt: string | null
  deadlineAt: string | null
  hoursAfterEarliestPublish: number | null
  errors: string[]
  warnings: string[]
}

export function verifyTrack1Commitment(opts: {
  commitment: unknown
  predictions: readonly Track1PredictionRow[]
  manifest: readonly Track1ManifestRow[]
  gitCommittedAt?: string
}): CommitmentVerificationResult {
  const errors: string[] = []
  const warnings: string[] = []

  const validated = validateCommitmentRecord(opts.commitment)
  const computedSha256 = computeTrack1PredictionsSha256(opts.predictions)

  if (!validated.ok) {
    return {
      valid: false,
      hashValid: false,
      forwardValid: false,
      status: 'RETROSPECTIVE',
      computedSha256,
      expectedSha256: '',
      earliestPublishedAt: findEarliestPublishedAt(opts.manifest),
      deadlineAt: null,
      hoursAfterEarliestPublish: null,
      errors: validated.errors.map((e) => `${e.field}: ${e.message}`),
      warnings,
    }
  }

  const record = validated.value
  const hashValid =
    computedSha256.toLowerCase() === record.predictions_sha256.toLowerCase()
  if (!hashValid) {
    errors.push(
      `SHA-256 mismatch: expected ${record.predictions_sha256}, computed ${computedSha256}.`,
    )
  }

  if (opts.predictions.length !== record.prediction_count) {
    errors.push(
      `Prediction count mismatch: commitment declares ${record.prediction_count}, file has ${opts.predictions.length}.`,
    )
  }

  for (const row of opts.predictions) {
    if (row.entrant_id !== record.entrant_id) {
      errors.push(
        `Entrant mismatch on video ${row.video_id}: expected ${record.entrant_id}, got ${row.entrant_id}.`,
      )
      break
    }
    if (row.cohort_id !== record.cohort_id) {
      errors.push(
        `Cohort mismatch on video ${row.video_id}: expected ${record.cohort_id}, got ${row.cohort_id}.`,
      )
      break
    }
    if (record.tier && row.tier !== record.tier) {
      errors.push(
        `Tier mismatch on video ${row.video_id}: expected ${record.tier}, got ${row.tier}.`,
      )
      break
    }
  }

  const earliestPublishedAt = findEarliestPublishedAt(opts.manifest)
  const latestPublishedAt = findLatestPublishedAt(opts.manifest)
  const effectiveCommittedAt = opts.gitCommittedAt ?? record.committed_at
  if (opts.gitCommittedAt) {
    const gitMs = Date.parse(opts.gitCommittedAt)
    const declaredMs = Date.parse(record.committed_at)
    if (Number.isNaN(gitMs)) {
      errors.push(`Invalid gitCommittedAt timestamp: ${opts.gitCommittedAt}.`)
    } else if (!Number.isNaN(declaredMs) && gitMs - declaredMs > GIT_CLOCK_SKEW_MS) {
      errors.push(
        `Backdated commitment rejected: git commit time (${opts.gitCommittedAt}) is >5m after declared committed_at (${record.committed_at}).`,
      )
    }
  }
  const windowCheck = evaluateCommitmentWindow(
    effectiveCommittedAt,
    earliestPublishedAt,
    latestPublishedAt,
  )

  if (!windowCheck.forwardValid) {
    warnings.push(
      `Commitment is RETROSPECTIVE: committed_at (${effectiveCommittedAt}) exceeds forward deadline (${windowCheck.deadlineAt ?? 'unknown'}).`,
    )
    if (record.status === 'FORWARD_VALID') {
      errors.push(
        `Commitment self-declared FORWARD_VALID, but committed_at exceeds forward deadline (${windowCheck.deadlineAt ?? 'unknown'}).`,
      )
    }
  }

  return {
    valid: errors.length === 0,
    hashValid,
    forwardValid: windowCheck.forwardValid,
    status: windowCheck.status,
    computedSha256,
    expectedSha256: record.predictions_sha256,
    earliestPublishedAt: windowCheck.earliestPublishedAt,
    deadlineAt: windowCheck.deadlineAt,
    hoursAfterEarliestPublish: windowCheck.hoursAfterEarliestPublish,
    errors,
    warnings,
  }
}

export function verifyTrack2Commitment(opts: {
  commitment: unknown
  predictions: readonly Track2PredictionRow[]
}): CommitmentVerificationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const validated = validateCommitmentRecord(opts.commitment)
  const computedSha256 = computeTrack2PredictionsSha256(opts.predictions)

  if (!validated.ok) {
    return {
      valid: false,
      hashValid: false,
      forwardValid: false,
      status: 'RETROSPECTIVE',
      computedSha256,
      expectedSha256: '',
      earliestPublishedAt: null,
      deadlineAt: null,
      hoursAfterEarliestPublish: null,
      errors: validated.errors.map((e) => `${e.field}: ${e.message}`),
      warnings,
    }
  }

  const record = validated.value
  const hashValid =
    computedSha256.toLowerCase() === record.predictions_sha256.toLowerCase()
  if (!hashValid) {
    errors.push(
      `SHA-256 mismatch: expected ${record.predictions_sha256}, computed ${computedSha256}.`,
    )
  }
  if (opts.predictions.length !== record.prediction_count) {
    errors.push(
      `Prediction count mismatch: commitment declares ${record.prediction_count}, file has ${opts.predictions.length}.`,
    )
  }

  return {
    valid: errors.length === 0,
    hashValid,
    forwardValid: record.status !== 'RETROSPECTIVE',
    status: record.status ?? 'FORWARD_VALID',
    computedSha256,
    expectedSha256: record.predictions_sha256,
    earliestPublishedAt: null,
    deadlineAt: null,
    hoursAfterEarliestPublish: null,
    errors,
    warnings,
  }
}

function getFlag(args: readonly string[], name: string): string | undefined {
  const eqPrefix = `--${name}=`
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a.startsWith(eqPrefix)) return a.slice(eqPrefix.length)
    if (a === `--${name}` && i + 1 < args.length) return args[i + 1]
  }
  return undefined
}

export function runCommitCli(argv: readonly string[]): number {
  const subcommand = argv[0]
  if (subcommand !== 'create' && subcommand !== 'verify') {
    console.error(
      'Usage:\n' +
        '  yt-bench commit create --predictions <path> --manifest <path> [--committed-at <iso>] [--out <path>]\n' +
        '  yt-bench commit verify --commitment <path> --predictions <path> --manifest <path>',
    )
    return 1
  }

  const predictionsPath = getFlag(argv, 'predictions')
  const manifestPath = getFlag(argv, 'manifest')
  const track = (getFlag(argv, 'track') ?? 'track1') as 'track1' | 'track2'
  if (!predictionsPath) {
    console.error('Missing required flag: --predictions <path>')
    return 1
  }

  const predRaw = readFileSync(predictionsPath, 'utf8')

  if (subcommand === 'create') {
    const outPath = getFlag(argv, 'out')
    const committedAt = getFlag(argv, 'committed-at')
    const modelVersion = getFlag(argv, 'model-version')
    const gitCommit = getFlag(argv, 'git-commit')

    let record: CommitmentRecord
    if (track === 'track1') {
      if (!manifestPath) {
        console.error('Track 1 commitment requires --manifest <path>.')
        return 1
      }
      const manifest = parseJsonl(
        readFileSync(manifestPath, 'utf8'),
        validateTrack1ManifestRow,
        manifestPath,
      )
      const predictions = parseJsonl(
        predRaw,
        validateTrack1PredictionRow,
        predictionsPath,
      )
      record = createTrack1Commitment({
        predictions,
        manifest,
        committedAt,
        modelVersion,
        gitCommit,
      })
    } else {
      const predictions = parseJsonl(
        predRaw,
        validateTrack2PredictionRow,
        predictionsPath,
      )
      record = createTrack2Commitment({
        predictions,
        committedAt,
        modelVersion,
        gitCommit,
      })
    }

    const json = `${JSON.stringify(record, null, 2)}\n`
    if (outPath) {
      mkdirSync(dirname(outPath), { recursive: true })
      writeFileSync(outPath, json, 'utf8')
      console.log(`Wrote commitment (${record.status}) to ${outPath}`)
    } else {
      process.stdout.write(json)
    }
    return 0
  }

  // verify
  const commitmentPath = getFlag(argv, 'commitment')
  if (!commitmentPath) {
    console.error('Missing required flag: --commitment <path>')
    return 1
  }
  const commitmentObj = JSON.parse(readFileSync(commitmentPath, 'utf8'))

  let result: CommitmentVerificationResult
  if (track === 'track1') {
    if (!manifestPath) {
      console.error('Track 1 verification requires --manifest <path>.')
      return 1
    }
    const manifest = parseJsonl(
      readFileSync(manifestPath, 'utf8'),
      validateTrack1ManifestRow,
      manifestPath,
    )
    const predictions = parseJsonl(
      predRaw,
      validateTrack1PredictionRow,
      predictionsPath,
    )
    result = verifyTrack1Commitment({
      commitment: commitmentObj,
      predictions,
      manifest,
    })
  } else {
    const predictions = parseJsonl(
      predRaw,
      validateTrack2PredictionRow,
      predictionsPath,
    )
    result = verifyTrack2Commitment({
      commitment: commitmentObj,
      predictions,
    })
  }

  console.log(JSON.stringify(result, null, 2))
  return result.valid ? 0 : 1
}

if (import.meta.main) {
  process.exit(runCommitCli(process.argv.slice(2)))
}
