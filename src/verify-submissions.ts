#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import {
  verifyTrack1Commitment,
  verifyTrack2Commitment,
  type CommitmentVerificationResult,
} from './commit.ts'
import {
  parseJsonl,
  validateCommitmentRecord,
  validateTrack1ManifestRow,
  validateTrack1OutcomeRow,
  validateTrack1PredictionRow,
  validateTrack2ManifestRow,
  validateTrack2OutcomeRow,
  validateTrack2PredictionRow,
  type CommitmentRecord,
  type Track1PredictionRow,
  type Track2PredictionRow,
} from './schema.ts'
import { scoreTrack1, scoreTrack2 } from './score.ts'

export interface VerifiedSubmissionEntry {
  commitmentPath: string
  predictionsPath: string
  manifestPath: string | null
  track: 'track1' | 'track2'
  cohortId: string
  entrantId: string
  valid: boolean
  status: string
  errors: string[]
  warnings: string[]
}

export interface ScoredCohortSummary {
  track: 'track1' | 'track2'
  cohortId: string
  horizon: 'd7' | 'd30' | 'ab'
  entrants: number
}

export interface VerifySubmissionsReport {
  checked: number
  passed: number
  failed: number
  scoredCohorts: ScoredCohortSummary[]
  results: VerifiedSubmissionEntry[]
  errors: string[]
}

function collectFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectFilesRecursive(full))
    else if (st.isFile()) out.push(full)
  }
  return out
}

function resolvePredictionsPath(commitmentDir: string, record: CommitmentRecord): string | null {
  const rawRecord = record as CommitmentRecord & { predictions_file?: string }
  if (typeof rawRecord.predictions_file === 'string' && rawRecord.predictions_file.trim()) {
    const explicit = join(commitmentDir, rawRecord.predictions_file.trim())
    if (existsSync(explicit)) return explicit
  }
  const candidates = readdirSync(commitmentDir)
    .filter((name) => name.startsWith('predictions') && name.endsWith('.jsonl'))
    .sort()
  if (candidates.length === 1) {
    return join(commitmentDir, candidates[0]!)
  }
  return null
}

function resolveTrack1ManifestPath(rootDir: string, cohortId: string): string | null {
  const candidates = [
    join(rootDir, 'cohorts', cohortId, `manifest-track1-${cohortId}.jsonl`),
    join(rootDir, 'manifests', `manifest-track1-${cohortId}.jsonl`),
    join(rootDir, 'fixtures', `manifest-track1-${cohortId}.jsonl`),
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

function resolveTrack2ManifestPath(rootDir: string, cohortId: string): string | null {
  const candidates = [
    join(rootDir, 'cohorts', cohortId, 'manifest-track2-ab.jsonl'),
    join(rootDir, 'manifests', 'manifest-track2-ab.jsonl'),
    join(rootDir, 'fixtures', 'manifest-track2-ab.jsonl'),
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

function resolveTrack1OutcomesPath(rootDir: string, cohortId: string, horizon: 7 | 30): string | null {
  const filename = `outcomes-track1-d${horizon}.jsonl`
  const candidates = [
    join(rootDir, 'cohorts', cohortId, filename),
    join(rootDir, 'manifests', filename),
    join(rootDir, 'fixtures', filename),
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

function resolveTrack2OutcomesPath(rootDir: string, cohortId: string): string | null {
  const candidates = [
    join(rootDir, 'cohorts', cohortId, 'outcomes-track2-ab.jsonl'),
    join(rootDir, 'manifests', 'outcomes-track2-ab.jsonl'),
    join(rootDir, 'fixtures', 'outcomes-track2-ab.jsonl'),
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

/**
 * Verifies every commitment + prediction pair under `<rootDir>/submissions`
 * and runs `yt-bench` scoring when matching cohort manifests and outcomes exist.
 */
export function verifySubmissionsTree(
  rootDir: string,
  opts: { submissionsSubdir?: string } = {},
): VerifySubmissionsReport {
  const absRoot = resolve(rootDir)
  const submissionsDir = join(absRoot, opts.submissionsSubdir ?? 'submissions')
  const files = collectFilesRecursive(submissionsDir)
  const commitmentFiles = files.filter((file) => {
    const base = file.split('/').pop() ?? ''
    return base === 'commitment.json' || (base.startsWith('commitment-') && base.endsWith('.json'))
  })

  const results: VerifiedSubmissionEntry[] = []
  const errors: string[] = []
  const scoredCohorts: ScoredCohortSummary[] = []

  const track1ByCohort = new Map<
    string,
    {
      manifestPath: string
      predictionsByEntrant: Map<string, Track1PredictionRow[]>
      commitmentsByEntrant: Map<string, CommitmentRecord>
    }
  >()
  const track2ByCohort = new Map<
    string,
    {
      manifestPath: string
      predictionsByEntrant: Map<string, Track2PredictionRow[]>
      commitmentsByEntrant: Map<string, CommitmentRecord>
    }
  >()

  for (const commitmentPath of commitmentFiles) {
    const relCommitment = relative(absRoot, commitmentPath)
    let parsedRaw: unknown
    try {
      parsedRaw = JSON.parse(readFileSync(commitmentPath, 'utf8'))
    } catch (err) {
      const msg = `${relCommitment}: invalid JSON (${err instanceof Error ? err.message : String(err)})`
      errors.push(msg)
      results.push({
        commitmentPath: relCommitment,
        predictionsPath: '',
        manifestPath: null,
        track: 'track1',
        cohortId: '',
        entrantId: '',
        valid: false,
        status: 'INVALID',
        errors: [msg],
        warnings: [],
      })
      continue
    }

    const validated = validateCommitmentRecord(parsedRaw)
    if (!validated.ok) {
      const msgs = validated.errors.map((e) => `${relCommitment} [${e.field}]: ${e.message}`)
      errors.push(...msgs)
      results.push({
        commitmentPath: relCommitment,
        predictionsPath: '',
        manifestPath: null,
        track: 'track1',
        cohortId: '',
        entrantId: '',
        valid: false,
        status: 'INVALID',
        errors: msgs,
        warnings: [],
      })
      continue
    }

    const record = validated.value
    const track = record.track ?? 'track1'
    const dir = dirname(commitmentPath)
    const predictionsPath = resolvePredictionsPath(dir, record)
    if (!predictionsPath) {
      const msg = `${relCommitment}: missing predictions JSONL file in ${relative(absRoot, dir)}`
      errors.push(msg)
      results.push({
        commitmentPath: relCommitment,
        predictionsPath: '',
        manifestPath: null,
        track,
        cohortId: record.cohort_id,
        entrantId: record.entrant_id,
        valid: false,
        status: 'INVALID',
        errors: [msg],
        warnings: [],
      })
      continue
    }

    const relPredictions = relative(absRoot, predictionsPath)
    if (track === 'track1') {
      const manifestPath = resolveTrack1ManifestPath(absRoot, record.cohort_id)
      if (!manifestPath) {
        const msg = `${relCommitment}: no Track 1 manifest found for cohort ${record.cohort_id}`
        errors.push(msg)
        results.push({
          commitmentPath: relCommitment,
          predictionsPath: relPredictions,
          manifestPath: null,
          track,
          cohortId: record.cohort_id,
          entrantId: record.entrant_id,
          valid: false,
          status: 'INVALID',
          errors: [msg],
          warnings: [],
        })
        continue
      }

      const relManifest = relative(absRoot, manifestPath)
      const manifest = parseJsonl(readFileSync(manifestPath, 'utf8'), validateTrack1ManifestRow, relManifest)
      const predictions = parseJsonl(readFileSync(predictionsPath, 'utf8'), validateTrack1PredictionRow, relPredictions)
      const verifyRes: CommitmentVerificationResult = verifyTrack1Commitment({
        commitment: parsedRaw,
        predictions,
        manifest,
      })

      if (!verifyRes.valid) {
        errors.push(...verifyRes.errors.map((e) => `${relCommitment}: ${e}`))
      }
      results.push({
        commitmentPath: relCommitment,
        predictionsPath: relPredictions,
        manifestPath: relManifest,
        track,
        cohortId: record.cohort_id,
        entrantId: record.entrant_id,
        valid: verifyRes.valid,
        status: verifyRes.status,
        errors: verifyRes.errors,
        warnings: verifyRes.warnings,
      })

      if (verifyRes.valid) {
        const bucket = track1ByCohort.get(record.cohort_id) ?? {
          manifestPath,
          predictionsByEntrant: new Map<string, Track1PredictionRow[]>(),
          commitmentsByEntrant: new Map<string, CommitmentRecord>(),
        }
        const existing = bucket.predictionsByEntrant.get(record.entrant_id) ?? []
        existing.push(...predictions)
        bucket.predictionsByEntrant.set(record.entrant_id, existing)
        const commKey = record.tier ? `${record.entrant_id}|${record.tier}` : record.entrant_id
        bucket.commitmentsByEntrant.set(commKey, record)
        track1ByCohort.set(record.cohort_id, bucket)
      }
    } else {
      const manifestPath = resolveTrack2ManifestPath(absRoot, record.cohort_id)
      const relManifest = manifestPath ? relative(absRoot, manifestPath) : null
      const predictions = parseJsonl(readFileSync(predictionsPath, 'utf8'), validateTrack2PredictionRow, relPredictions)
      const verifyRes = verifyTrack2Commitment({
        commitment: parsedRaw,
        predictions,
      })

      if (!verifyRes.valid) {
        errors.push(...verifyRes.errors.map((e) => `${relCommitment}: ${e}`))
      }
      results.push({
        commitmentPath: relCommitment,
        predictionsPath: relPredictions,
        manifestPath: relManifest,
        track,
        cohortId: record.cohort_id,
        entrantId: record.entrant_id,
        valid: verifyRes.valid,
        status: verifyRes.status,
        errors: verifyRes.errors,
        warnings: verifyRes.warnings,
      })

      if (verifyRes.valid && manifestPath) {
        const bucket = track2ByCohort.get(record.cohort_id) ?? {
          manifestPath,
          predictionsByEntrant: new Map<string, Track2PredictionRow[]>(),
          commitmentsByEntrant: new Map<string, CommitmentRecord>(),
        }
        const existing = bucket.predictionsByEntrant.get(record.entrant_id) ?? []
        existing.push(...predictions)
        bucket.predictionsByEntrant.set(record.entrant_id, existing)
        bucket.commitmentsByEntrant.set(record.entrant_id, record)
        track2ByCohort.set(record.cohort_id, bucket)
      }
    }
  }

  for (const [cohortId, bucket] of track1ByCohort) {
    const manifest = parseJsonl(readFileSync(bucket.manifestPath, 'utf8'), validateTrack1ManifestRow, bucket.manifestPath)
    for (const horizon of [7, 30] as const) {
      const outcomesPath = resolveTrack1OutcomesPath(absRoot, cohortId, horizon)
      if (!outcomesPath) continue
      const outcomes = parseJsonl(readFileSync(outcomesPath, 'utf8'), validateTrack1OutcomeRow, outcomesPath)
      if (outcomes.length === 0) continue
      const board = scoreTrack1({
        manifest,
        outcomes,
        predictionsByEntrant: bucket.predictionsByEntrant,
        commitmentsByEntrant: bucket.commitmentsByEntrant,
        horizonDays: horizon,
        permB: 200,
        bootstrapB: 100,
        includeRetrospective: true,
      })
      scoredCohorts.push({
        track: 'track1',
        cohortId,
        horizon: horizon === 7 ? 'd7' : 'd30',
        entrants: Object.values(board.tiers).reduce((sum, slice) => sum + (slice?.entrants.length ?? 0), 0),
      })
    }
  }

  for (const [cohortId, bucket] of track2ByCohort) {
    const outcomesPath = resolveTrack2OutcomesPath(absRoot, cohortId)
    if (!outcomesPath) continue
    const manifest = parseJsonl(readFileSync(bucket.manifestPath, 'utf8'), validateTrack2ManifestRow, bucket.manifestPath)
    const outcomes = parseJsonl(readFileSync(outcomesPath, 'utf8'), validateTrack2OutcomeRow, outcomesPath)
    if (outcomes.length === 0) continue
    const board = scoreTrack2({
      manifest,
      outcomes,
      predictionsByEntrant: bucket.predictionsByEntrant,
      commitmentsByEntrant: bucket.commitmentsByEntrant,
      includeRetrospective: true,
    })
    scoredCohorts.push({
      track: 'track2',
      cohortId,
      horizon: 'ab',
      entrants: board.entrants.length,
    })
  }

  const passed = results.filter((r) => r.valid).length
  const failed = results.length - passed
  return {
    checked: results.length,
    passed,
    failed,
    scoredCohorts,
    results,
    errors,
  }
}

if (import.meta.main) {
  const rootArg = process.argv[2] ?? process.cwd()
  const report = verifySubmissionsTree(rootArg)
  console.log(JSON.stringify(report, null, 2))
  process.exit(report.failed > 0 || report.errors.length > 0 ? 1 : 0)
}
