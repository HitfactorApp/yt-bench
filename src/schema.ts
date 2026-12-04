import { createHash } from 'node:crypto'

export const SCHEMA_VERSION = '1.0' as const
export const VIEW_RULE_START_ISO = '2026-08-24T00:00:00.000Z'

export const TRACK1_TIERS = ['T1_TITLE', 'T2_PACKAGE', 'T3_HOOK'] as const
export type Track1Tier = (typeof TRACK1_TIERS)[number]

export const ENTRANT_TIERS = [
  'zero_shot_llm',
  'context_llm',
  'specialized_system',
] as const
export type EntrantTier = (typeof ENTRANT_TIERS)[number]

export const TRACK2_SOURCES = ['studio', 'wayback', 'rotations'] as const
export type Track2Source = (typeof TRACK2_SOURCES)[number]

export const TRACK2_MODALITIES = ['thumbnail', 'title', 'both'] as const
export type Track2Modality = (typeof TRACK2_MODALITIES)[number]

export const COMMITMENT_STATUSES = ['FORWARD_VALID', 'RETROSPECTIVE'] as const
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number]

export type Track1Horizon = 7 | 30
export type Track2Arm = 'a' | 'b'
export type Track2PredictedArm = 'a' | 'b' | 'tie'

export interface ChannelHistoryEntry {
  video_id: string
  title: string
  published_at: string
  views_at_cutoff: number
  read_at: string
}

export interface Track1ManifestRow {
  schema_version: '1.0'
  cohort_id: string
  video_id: string
  channel_id: string
  channel_handle: string
  channel_title: string
  channel_niche: string
  published_at: string
  snapshot_at: string
  duration_seconds: number
  title: string
  description: string | null
  thumbnail_url: string
  thumbnail_sha256: string
  opening_hook: string | null
  input_hash: string
  channel_history: ChannelHistoryEntry[]
}

export interface Track1OutcomeRow {
  schema_version?: '1.0'
  cohort_id?: string
  video_id: string
  channel_id: string
  age_days: Track1Horizon
  views: number
  rel: number
  read_at: string
  view_rule_start: string
  peer_count?: number
  peer_median_log_views?: number
}

export interface Track2ArmSpec {
  arm_id: string
  title: string
  thumbnail_url: string | null
  thumbnail_sha256: string | null
}

export interface Track2ManifestRow {
  schema_version: '1.0'
  pair_id: string
  video_id: string
  channel_handle: string
  source: Track2Source
  modality: Track2Modality
  arm_a: Track2ArmSpec
  arm_b: Track2ArmSpec
  input_hash?: string
}

export interface Track2OutcomeRow {
  schema_version?: '1.0'
  pair_id: string
  video_id?: string
  winner_arm: Track2Arm
  margin?: number | null
  quality?: string | number | null
  source?: Track2Source
  modality?: Track2Modality
}

export interface Track1PredictionRow {
  schema_version: '1.0'
  cohort_id: string
  tier: Track1Tier
  entrant_id: string
  entrant_tier: EntrantTier
  video_id: string
  input_hash: string
  score: number
  predicted_log_views_d30: number | null
  interval_lo80_d30: number | null
  interval_hi80_d30: number | null
  latency_ms: number
  cost_usd: number | null
  scored_at: string
}

export interface Track2PredictionRow {
  schema_version: '1.0'
  cohort_id?: string
  pair_id: string
  video_id?: string
  entrant_id: string
  entrant_tier: EntrantTier
  predicted_arm: Track2PredictedArm
  input_hash?: string
  score_a?: number | null
  score_b?: number | null
  confidence?: number | null
  latency_ms: number
  cost_usd: number | null
  scored_at: string
}

export interface CommitmentRecord {
  schema_version: '1.0'
  cohort_id: string
  entrant_id: string
  entrant_tier: EntrantTier
  track?: 'track1' | 'track2'
  tier?: Track1Tier | null
  predictions_sha256: string
  prediction_count: number
  committed_at: string
  earliest_published_at?: string | null
  status?: CommitmentStatus
  model_version?: string
  git_commit?: string
  notes?: string
}

export interface ValidationError {
  field: string
  message: string
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ValidationError[] }

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i
const FORBIDDEN_INTERNAL_FIELDS = [
  'organization_id',
  'internal_id',
  'db_id',
  'user_id',
] as const
const FORBIDDEN_PREDICTION_FIELDS = [
  ...FORBIDDEN_INTERNAL_FIELDS,
  'prompt',
  'raw_prompt',
  'avatar_text',
  'raw_trace',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 10) return false
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return false
  return !Number.isNaN(Date.parse(value))
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value)
}

function checkForbiddenFields(
  obj: Record<string, unknown>,
  forbidden: readonly string[],
  errors: ValidationError[],
): void {
  for (const key of forbidden) {
    if (key in obj && obj[key] !== undefined) {
      errors.push({
        field: key,
        message: `Forbidden private or internal field "${key}" is not allowed in public files.`,
      })
    }
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
  return `{${parts.join(',')}}`
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

export function computeTrack1InputHash(
  row: Omit<Track1ManifestRow, 'input_hash'>,
): string {
  const payload = {
    schema_version: row.schema_version,
    cohort_id: row.cohort_id,
    video_id: row.video_id,
    channel_id: row.channel_id,
    channel_handle: row.channel_handle,
    channel_title: row.channel_title,
    channel_niche: row.channel_niche,
    published_at: row.published_at,
    snapshot_at: row.snapshot_at,
    duration_seconds: row.duration_seconds,
    title: row.title,
    description: row.description,
    thumbnail_url: row.thumbnail_url,
    thumbnail_sha256: row.thumbnail_sha256,
    opening_hook: row.opening_hook,
    channel_history: row.channel_history.map((h) => ({
      video_id: h.video_id,
      title: h.title,
      published_at: h.published_at,
      views_at_cutoff: h.views_at_cutoff,
      read_at: h.read_at,
    })),
  }
  return sha256Hex(canonicalJson(payload))
}

export function computeTrack2InputHash(
  row: Omit<Track2ManifestRow, 'input_hash'>,
): string {
  const payload = {
    schema_version: row.schema_version,
    pair_id: row.pair_id,
    video_id: row.video_id,
    channel_handle: row.channel_handle,
    source: row.source,
    modality: row.modality,
    arm_a: row.arm_a,
    arm_b: row.arm_b,
  }
  return sha256Hex(canonicalJson(payload))
}

export function validateTrack1ManifestRow(
  raw: unknown,
): ValidationResult<Track1ManifestRow> {
  const errors: ValidationError[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ field: '$', message: 'Expected an object.' }] }
  }

  checkForbiddenFields(raw, FORBIDDEN_INTERNAL_FIELDS, errors)

  if (raw.schema_version !== SCHEMA_VERSION) {
    errors.push({ field: 'schema_version', message: `Expected "${SCHEMA_VERSION}".` })
  }
  if (!isNonEmptyString(raw.cohort_id)) {
    errors.push({ field: 'cohort_id', message: 'Required non-empty string.' })
  }
  if (typeof raw.video_id !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(raw.video_id)) {
    errors.push({ field: 'video_id', message: 'Expected an 11-character YouTube video ID.' })
  }
  if (!isNonEmptyString(raw.channel_id)) {
    errors.push({ field: 'channel_id', message: 'Required non-empty public channel ID.' })
  }
  if (!isNonEmptyString(raw.channel_handle)) {
    errors.push({ field: 'channel_handle', message: 'Required non-empty string.' })
  }
  if (!isNonEmptyString(raw.channel_title)) {
    errors.push({ field: 'channel_title', message: 'Required non-empty string.' })
  }
  if (!isNonEmptyString(raw.channel_niche)) {
    errors.push({ field: 'channel_niche', message: 'Required non-empty string.' })
  }
  if (!isIsoTimestamp(raw.published_at)) {
    errors.push({ field: 'published_at', message: 'Required valid ISO-8601 timestamp.' })
  }
  if (!isIsoTimestamp(raw.snapshot_at)) {
    errors.push({ field: 'snapshot_at', message: 'Required valid ISO-8601 timestamp.' })
  }
  if (
    isIsoTimestamp(raw.published_at) &&
    isIsoTimestamp(raw.snapshot_at) &&
    Date.parse(raw.snapshot_at) < Date.parse(raw.published_at)
  ) {
    errors.push({
      field: 'snapshot_at',
      message: 'snapshot_at must be greater than or equal to published_at.',
    })
  }
  if (!isFiniteNumber(raw.duration_seconds) || raw.duration_seconds <= 0) {
    errors.push({ field: 'duration_seconds', message: 'Required positive number.' })
  }
  if (!isNonEmptyString(raw.title)) {
    errors.push({ field: 'title', message: 'Required non-empty string.' })
  }
  if (raw.description !== null && typeof raw.description !== 'string') {
    errors.push({ field: 'description', message: 'Expected string or null.' })
  }
  if (!isHttpUrl(raw.thumbnail_url)) {
    errors.push({ field: 'thumbnail_url', message: 'Required valid http(s) URL.' })
  }
  if (!isSha256Hex(raw.thumbnail_sha256)) {
    errors.push({
      field: 'thumbnail_sha256',
      message: 'Required 64-character hex SHA-256 digest.',
    })
  }
  if (raw.opening_hook !== null && typeof raw.opening_hook !== 'string') {
    errors.push({ field: 'opening_hook', message: 'Expected string or null.' })
  }
  if (!isNonEmptyString(raw.input_hash)) {
    errors.push({ field: 'input_hash', message: 'Required non-empty input_hash string.' })
  }

  const snapshotMs = isIsoTimestamp(raw.snapshot_at) ? Date.parse(raw.snapshot_at) : Number.NaN
  if (!Array.isArray(raw.channel_history)) {
    errors.push({ field: 'channel_history', message: 'Required array.' })
  } else {
    for (let i = 0; i < raw.channel_history.length; i++) {
      const entry = raw.channel_history[i]
      const prefix = `channel_history[${i}]`
      if (!isRecord(entry)) {
        errors.push({ field: prefix, message: 'Expected an object.' })
        continue
      }
      if (typeof entry.video_id !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(entry.video_id)) {
        errors.push({
          field: `${prefix}.video_id`,
          message: 'Expected an 11-character YouTube video ID.',
        })
      }
      if (!isNonEmptyString(entry.title)) {
        errors.push({ field: `${prefix}.title`, message: 'Required non-empty string.' })
      }
      if (!isIsoTimestamp(entry.published_at)) {
        errors.push({
          field: `${prefix}.published_at`,
          message: 'Required valid ISO-8601 timestamp.',
        })
      } else if (!Number.isNaN(snapshotMs) && Date.parse(entry.published_at) >= snapshotMs) {
        errors.push({
          field: `${prefix}.published_at`,
          message: 'History published_at must be strictly before snapshot_at.',
        })
      }
      if (!isFiniteNumber(entry.views_at_cutoff) || entry.views_at_cutoff < 0) {
        errors.push({
          field: `${prefix}.views_at_cutoff`,
          message: 'Required non-negative finite number.',
        })
      }
      if (!isIsoTimestamp(entry.read_at)) {
        errors.push({
          field: `${prefix}.read_at`,
          message: 'Required valid ISO-8601 timestamp.',
        })
      } else if (!Number.isNaN(snapshotMs) && Date.parse(entry.read_at) >= snapshotMs) {
        errors.push({
          field: `${prefix}.read_at`,
          message: 'History read_at must be strictly before snapshot_at.',
        })
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: raw as unknown as Track1ManifestRow }
}

export function validateTrack1OutcomeRow(
  raw: unknown,
): ValidationResult<Track1OutcomeRow> {
  const errors: ValidationError[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ field: '$', message: 'Expected an object.' }] }
  }

  checkForbiddenFields(raw, FORBIDDEN_INTERNAL_FIELDS, errors)

  if (raw.schema_version !== undefined && raw.schema_version !== SCHEMA_VERSION) {
    errors.push({ field: 'schema_version', message: `Expected "${SCHEMA_VERSION}".` })
  }
  if (typeof raw.video_id !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(raw.video_id)) {
    errors.push({ field: 'video_id', message: 'Expected an 11-character YouTube video ID.' })
  }
  if (!isNonEmptyString(raw.channel_id)) {
    errors.push({ field: 'channel_id', message: 'Required non-empty public channel ID.' })
  }
  if (raw.age_days !== 7 && raw.age_days !== 30) {
    errors.push({ field: 'age_days', message: 'Expected 7 or 30.' })
  }

  const viewsValue = raw.views !== undefined ? raw.views : raw.total_views
  if (!isFiniteNumber(viewsValue) || viewsValue < 0) {
    errors.push({ field: 'views', message: 'Required non-negative finite number.' })
  }
  if (!isFiniteNumber(raw.rel)) {
    errors.push({ field: 'rel', message: 'Required finite number.' })
  }
  if (!isIsoTimestamp(raw.read_at)) {
    errors.push({ field: 'read_at', message: 'Required valid ISO-8601 timestamp.' })
  }
  if (!isIsoTimestamp(raw.view_rule_start)) {
    errors.push({ field: 'view_rule_start', message: 'Required valid ISO-8601 timestamp.' })
  }
  if (
    raw.peer_count !== undefined &&
    (!isFiniteNumber(raw.peer_count) || raw.peer_count < 0)
  ) {
    errors.push({ field: 'peer_count', message: 'Expected non-negative number.' })
  }
  if (raw.peer_median_log_views !== undefined && !isFiniteNumber(raw.peer_median_log_views)) {
    errors.push({ field: 'peer_median_log_views', message: 'Expected finite number.' })
  }

  if (errors.length > 0) return { ok: false, errors }
  const normalized: Track1OutcomeRow = {
    ...(raw.schema_version === SCHEMA_VERSION ? { schema_version: SCHEMA_VERSION } : {}),
    ...(isNonEmptyString(raw.cohort_id) ? { cohort_id: raw.cohort_id } : {}),
    video_id: raw.video_id as string,
    channel_id: raw.channel_id as string,
    age_days: raw.age_days as Track1Horizon,
    views: viewsValue as number,
    rel: raw.rel as number,
    read_at: raw.read_at as string,
    view_rule_start: raw.view_rule_start as string,
    ...(typeof raw.peer_count === 'number' ? { peer_count: raw.peer_count } : {}),
    ...(typeof raw.peer_median_log_views === 'number'
      ? { peer_median_log_views: raw.peer_median_log_views }
      : {}),
  }
  return { ok: true, value: normalized }
}

function validateTrack2Arm(
  raw: unknown,
  field: string,
  modality: Track2Modality | null,
  errors: ValidationError[],
): void {
  if (!isRecord(raw)) {
    errors.push({ field, message: 'Expected an object.' })
    return
  }
  if (!isNonEmptyString(raw.arm_id)) {
    errors.push({ field: `${field}.arm_id`, message: 'Required non-empty string.' })
  }
  if (typeof raw.title !== 'string' || (modality !== 'thumbnail' && raw.title.trim().length === 0)) {
    errors.push({ field: `${field}.title`, message: 'Required string.' })
  }
  const needsThumb = modality === 'thumbnail' || modality === 'both'
  if (raw.thumbnail_url !== null && raw.thumbnail_url !== undefined) {
    if (!isHttpUrl(raw.thumbnail_url)) {
      errors.push({ field: `${field}.thumbnail_url`, message: 'Expected valid http(s) URL or null.' })
    }
  } else if (needsThumb) {
    errors.push({
      field: `${field}.thumbnail_url`,
      message: `Required valid http(s) URL for modality "${modality}".`,
    })
  }
  if (raw.thumbnail_sha256 !== null && raw.thumbnail_sha256 !== undefined) {
    if (!isSha256Hex(raw.thumbnail_sha256)) {
      errors.push({
        field: `${field}.thumbnail_sha256`,
        message: 'Expected 64-character hex SHA-256 digest or null.',
      })
    }
  } else if (needsThumb) {
    errors.push({
      field: `${field}.thumbnail_sha256`,
      message: `Required 64-character hex SHA-256 digest for modality "${modality}".`,
    })
  }
}

export function validateTrack2ManifestRow(
  raw: unknown,
): ValidationResult<Track2ManifestRow> {
  const errors: ValidationError[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ field: '$', message: 'Expected an object.' }] }
  }

  checkForbiddenFields(raw, FORBIDDEN_INTERNAL_FIELDS, errors)

  if ('winner_arm' in raw && raw.winner_arm !== undefined) {
    errors.push({
      field: 'winner_arm',
      message: 'Winner labels must not appear in Track 2 manifest files.',
    })
  }
  if ('winner' in raw && raw.winner !== undefined) {
    errors.push({
      field: 'winner',
      message: 'Winner labels must not appear in Track 2 manifest files.',
    })
  }
  if (raw.schema_version !== SCHEMA_VERSION) {
    errors.push({ field: 'schema_version', message: `Expected "${SCHEMA_VERSION}".` })
  }
  if (!isNonEmptyString(raw.pair_id)) {
    errors.push({ field: 'pair_id', message: 'Required non-empty string.' })
  }
  if (typeof raw.video_id !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(raw.video_id)) {
    errors.push({ field: 'video_id', message: 'Expected an 11-character YouTube video ID.' })
  }
  if (!isNonEmptyString(raw.channel_handle)) {
    errors.push({ field: 'channel_handle', message: 'Required non-empty string.' })
  }
  if (!TRACK2_SOURCES.includes(raw.source as Track2Source)) {
    errors.push({
      field: 'source',
      message: `Expected one of: ${TRACK2_SOURCES.join(', ')}.`,
    })
  }
  const modalityValid = TRACK2_MODALITIES.includes(raw.modality as Track2Modality)
  if (!modalityValid) {
    errors.push({
      field: 'modality',
      message: `Expected one of: ${TRACK2_MODALITIES.join(', ')}.`,
    })
  }
  const modality = modalityValid ? (raw.modality as Track2Modality) : null
  validateTrack2Arm(raw.arm_a, 'arm_a', modality, errors)
  validateTrack2Arm(raw.arm_b, 'arm_b', modality, errors)

  if (raw.input_hash !== undefined && !isNonEmptyString(raw.input_hash)) {
    errors.push({ field: 'input_hash', message: 'Expected non-empty string when present.' })
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: raw as unknown as Track2ManifestRow }
}

export function validateTrack2OutcomeRow(
  raw: unknown,
): ValidationResult<Track2OutcomeRow> {
  const errors: ValidationError[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ field: '$', message: 'Expected an object.' }] }
  }

  checkForbiddenFields(raw, FORBIDDEN_INTERNAL_FIELDS, errors)

  if (raw.schema_version !== undefined && raw.schema_version !== SCHEMA_VERSION) {
    errors.push({ field: 'schema_version', message: `Expected "${SCHEMA_VERSION}".` })
  }
  if (!isNonEmptyString(raw.pair_id)) {
    errors.push({ field: 'pair_id', message: 'Required non-empty string.' })
  }
  if (raw.winner_arm !== 'a' && raw.winner_arm !== 'b') {
    errors.push({ field: 'winner_arm', message: 'Expected "a" or "b".' })
  }
  if (
    raw.video_id !== undefined &&
    (typeof raw.video_id !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(raw.video_id))
  ) {
    errors.push({ field: 'video_id', message: 'Expected an 11-character YouTube video ID.' })
  }
  if (raw.margin !== undefined && raw.margin !== null && !isFiniteNumber(raw.margin)) {
    errors.push({ field: 'margin', message: 'Expected finite number or null.' })
  }
  if (
    raw.source !== undefined &&
    !TRACK2_SOURCES.includes(raw.source as Track2Source)
  ) {
    errors.push({ field: 'source', message: `Expected one of: ${TRACK2_SOURCES.join(', ')}.` })
  }
  if (
    raw.modality !== undefined &&
    !TRACK2_MODALITIES.includes(raw.modality as Track2Modality)
  ) {
    errors.push({
      field: 'modality',
      message: `Expected one of: ${TRACK2_MODALITIES.join(', ')}.`,
    })
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: raw as unknown as Track2OutcomeRow }
}

export function validateTrack1PredictionRow(
  raw: unknown,
): ValidationResult<Track1PredictionRow> {
  const errors: ValidationError[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ field: '$', message: 'Expected an object.' }] }
  }

  checkForbiddenFields(raw, FORBIDDEN_PREDICTION_FIELDS, errors)

  if (raw.schema_version !== SCHEMA_VERSION) {
    errors.push({ field: 'schema_version', message: `Expected "${SCHEMA_VERSION}".` })
  }
  if (!isNonEmptyString(raw.cohort_id)) {
    errors.push({ field: 'cohort_id', message: 'Required non-empty string.' })
  }
  if (!TRACK1_TIERS.includes(raw.tier as Track1Tier)) {
    errors.push({ field: 'tier', message: `Expected one of: ${TRACK1_TIERS.join(', ')}.` })
  }
  if (!isNonEmptyString(raw.entrant_id)) {
    errors.push({ field: 'entrant_id', message: 'Required non-empty string.' })
  }
  if (!ENTRANT_TIERS.includes(raw.entrant_tier as EntrantTier)) {
    errors.push({
      field: 'entrant_tier',
      message: `Expected one of: ${ENTRANT_TIERS.join(', ')}.`,
    })
  }
  if (typeof raw.video_id !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(raw.video_id)) {
    errors.push({ field: 'video_id', message: 'Expected an 11-character YouTube video ID.' })
  }
  if (!isNonEmptyString(raw.input_hash)) {
    errors.push({ field: 'input_hash', message: 'Required non-empty input_hash string.' })
  }
  if (!isFiniteNumber(raw.score)) {
    errors.push({ field: 'score', message: 'Required finite number.' })
  }

  const predLog = raw.predicted_log_views_d30 ?? null
  const lo80 = raw.interval_lo80_d30 ?? null
  const hi80 = raw.interval_hi80_d30 ?? null
  if (predLog !== null && !isFiniteNumber(predLog)) {
    errors.push({ field: 'predicted_log_views_d30', message: 'Expected finite number or null.' })
  }
  if (lo80 !== null && !isFiniteNumber(lo80)) {
    errors.push({ field: 'interval_lo80_d30', message: 'Expected finite number or null.' })
  }
  if (hi80 !== null && !isFiniteNumber(hi80)) {
    errors.push({ field: 'interval_hi80_d30', message: 'Expected finite number or null.' })
  }
  if (isFiniteNumber(lo80) && isFiniteNumber(hi80) && lo80 > hi80) {
    errors.push({
      field: 'interval_lo80_d30',
      message: 'interval_lo80_d30 must be less than or equal to interval_hi80_d30.',
    })
  }
  if (!isFiniteNumber(raw.latency_ms) || raw.latency_ms < 0) {
    errors.push({ field: 'latency_ms', message: 'Required non-negative finite number.' })
  }
  if (raw.cost_usd !== null && raw.cost_usd !== undefined && (!isFiniteNumber(raw.cost_usd) || raw.cost_usd < 0)) {
    errors.push({ field: 'cost_usd', message: 'Expected non-negative finite number or null.' })
  }
  if (!isIsoTimestamp(raw.scored_at)) {
    errors.push({ field: 'scored_at', message: 'Required valid ISO-8601 timestamp.' })
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      schema_version: SCHEMA_VERSION,
      cohort_id: raw.cohort_id as string,
      tier: raw.tier as Track1Tier,
      entrant_id: raw.entrant_id as string,
      entrant_tier: raw.entrant_tier as EntrantTier,
      video_id: raw.video_id as string,
      input_hash: raw.input_hash as string,
      score: raw.score as number,
      predicted_log_views_d30: predLog as number | null,
      interval_lo80_d30: lo80 as number | null,
      interval_hi80_d30: hi80 as number | null,
      latency_ms: raw.latency_ms as number,
      cost_usd: raw.cost_usd === undefined ? null : (raw.cost_usd as number | null),
      scored_at: raw.scored_at as string,
    },
  }
}

export function validateTrack2PredictionRow(
  raw: unknown,
): ValidationResult<Track2PredictionRow> {
  const errors: ValidationError[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ field: '$', message: 'Expected an object.' }] }
  }

  checkForbiddenFields(raw, FORBIDDEN_PREDICTION_FIELDS, errors)

  if (raw.schema_version !== SCHEMA_VERSION) {
    errors.push({ field: 'schema_version', message: `Expected "${SCHEMA_VERSION}".` })
  }
  if (!isNonEmptyString(raw.pair_id)) {
    errors.push({ field: 'pair_id', message: 'Required non-empty string.' })
  }
  if (!isNonEmptyString(raw.entrant_id)) {
    errors.push({ field: 'entrant_id', message: 'Required non-empty string.' })
  }
  if (!ENTRANT_TIERS.includes(raw.entrant_tier as EntrantTier)) {
    errors.push({
      field: 'entrant_tier',
      message: `Expected one of: ${ENTRANT_TIERS.join(', ')}.`,
    })
  }
  if (raw.predicted_arm !== 'a' && raw.predicted_arm !== 'b' && raw.predicted_arm !== 'tie') {
    errors.push({ field: 'predicted_arm', message: 'Expected "a", "b", or "tie".' })
  }
  if (
    raw.video_id !== undefined &&
    (typeof raw.video_id !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(raw.video_id))
  ) {
    errors.push({ field: 'video_id', message: 'Expected an 11-character YouTube video ID.' })
  }
  if (raw.score_a !== undefined && raw.score_a !== null && !isFiniteNumber(raw.score_a)) {
    errors.push({ field: 'score_a', message: 'Expected finite number or null.' })
  }
  if (raw.score_b !== undefined && raw.score_b !== null && !isFiniteNumber(raw.score_b)) {
    errors.push({ field: 'score_b', message: 'Expected finite number or null.' })
  }
  if (
    raw.confidence !== undefined &&
    raw.confidence !== null &&
    (!isFiniteNumber(raw.confidence) || raw.confidence < 0 || raw.confidence > 1)
  ) {
    errors.push({ field: 'confidence', message: 'Expected finite number in [0, 1] or null.' })
  }
  if (!isFiniteNumber(raw.latency_ms) || raw.latency_ms < 0) {
    errors.push({ field: 'latency_ms', message: 'Required non-negative finite number.' })
  }
  if (raw.cost_usd !== null && raw.cost_usd !== undefined && (!isFiniteNumber(raw.cost_usd) || raw.cost_usd < 0)) {
    errors.push({ field: 'cost_usd', message: 'Expected non-negative finite number or null.' })
  }
  if (!isIsoTimestamp(raw.scored_at)) {
    errors.push({ field: 'scored_at', message: 'Required valid ISO-8601 timestamp.' })
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      ...(raw as unknown as Track2PredictionRow),
      cost_usd: raw.cost_usd === undefined ? null : (raw.cost_usd as number | null),
    },
  }
}

export function validateCommitmentRecord(
  raw: unknown,
): ValidationResult<CommitmentRecord> {
  const errors: ValidationError[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ field: '$', message: 'Expected an object.' }] }
  }

  checkForbiddenFields(raw, FORBIDDEN_INTERNAL_FIELDS, errors)

  if (raw.schema_version !== SCHEMA_VERSION) {
    errors.push({ field: 'schema_version', message: `Expected "${SCHEMA_VERSION}".` })
  }
  if (!isNonEmptyString(raw.cohort_id)) {
    errors.push({ field: 'cohort_id', message: 'Required non-empty string.' })
  }
  if (!isNonEmptyString(raw.entrant_id)) {
    errors.push({ field: 'entrant_id', message: 'Required non-empty string.' })
  }
  if (!ENTRANT_TIERS.includes(raw.entrant_tier as EntrantTier)) {
    errors.push({
      field: 'entrant_tier',
      message: `Expected one of: ${ENTRANT_TIERS.join(', ')}.`,
    })
  }
  if (raw.track !== undefined && raw.track !== 'track1' && raw.track !== 'track2') {
    errors.push({ field: 'track', message: 'Expected "track1" or "track2".' })
  }
  if (
    raw.tier !== undefined &&
    raw.tier !== null &&
    !TRACK1_TIERS.includes(raw.tier as Track1Tier)
  ) {
    errors.push({ field: 'tier', message: `Expected one of: ${TRACK1_TIERS.join(', ')} or null.` })
  }
  if (!isSha256Hex(raw.predictions_sha256)) {
    errors.push({
      field: 'predictions_sha256',
      message: 'Required 64-character hex SHA-256 digest.',
    })
  }
  if (
    !isFiniteNumber(raw.prediction_count) ||
    !Number.isInteger(raw.prediction_count) ||
    raw.prediction_count < 0
  ) {
    errors.push({ field: 'prediction_count', message: 'Required non-negative integer.' })
  }
  if (!isIsoTimestamp(raw.committed_at)) {
    errors.push({ field: 'committed_at', message: 'Required valid ISO-8601 timestamp.' })
  }
  if (
    raw.earliest_published_at !== undefined &&
    raw.earliest_published_at !== null &&
    !isIsoTimestamp(raw.earliest_published_at)
  ) {
    errors.push({
      field: 'earliest_published_at',
      message: 'Expected valid ISO-8601 timestamp or null.',
    })
  }
  if (
    raw.status !== undefined &&
    !COMMITMENT_STATUSES.includes(raw.status as CommitmentStatus)
  ) {
    errors.push({
      field: 'status',
      message: `Expected one of: ${COMMITMENT_STATUSES.join(', ')}.`,
    })
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: raw as unknown as CommitmentRecord }
}

export class SchemaValidationError extends Error {
  readonly errors: Array<{ line: number; field: string; message: string }>

  constructor(
    source: string,
    errors: Array<{ line: number; field: string; message: string }>,
  ) {
    const preview = errors
      .slice(0, 10)
      .map((e) => `  line ${e.line} [${e.field}]: ${e.message}`)
      .join('\n')
    const suffix = errors.length > 10 ? `\n  ... and ${errors.length - 10} more` : ''
    super(`Validation failed for ${source} (${errors.length} error(s)):\n${preview}${suffix}`)
    this.name = 'SchemaValidationError'
    this.errors = errors
  }
}

export function parseJsonl<T>(
  content: string,
  validator: (raw: unknown) => ValidationResult<T>,
  source = 'input.jsonl',
): T[] {
  const lines = content.split(/\r?\n/)
  const rows: T[] = []
  const allErrors: Array<{ line: number; field: string; message: string }> = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? ''
    if (line.length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (err) {
      allErrors.push({
        line: i + 1,
        field: '$',
        message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      })
      continue
    }
    const result = validator(parsed)
    if (result.ok) {
      rows.push(result.value)
    } else {
      for (const e of result.errors) {
        allErrors.push({ line: i + 1, field: e.field, message: e.message })
      }
    }
  }

  if (allErrors.length > 0) {
    throw new SchemaValidationError(source, allErrors)
  }
  return rows
}

export function serializeJsonl<T>(rows: readonly T[], canonical = false): string {
  if (rows.length === 0) return ''
  return `${rows.map((r) => (canonical ? canonicalJson(r) : JSON.stringify(r))).join('\n')}\n`
}
