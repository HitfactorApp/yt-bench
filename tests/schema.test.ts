import { describe, expect, test } from 'bun:test'
import {
  SCHEMA_VERSION,
  SchemaValidationError,
  VIEW_RULE_START_ISO,
  computeTrack1InputHash,
  parseJsonl,
  sha256Hex,
  validateCommitmentRecord,
  validateTrack1ManifestRow,
  validateTrack1OutcomeRow,
  validateTrack1PredictionRow,
  validateTrack2ManifestRow,
  validateTrack2OutcomeRow,
  validateTrack2PredictionRow,
} from '../src/schema.ts'

function validTrack1Manifest() {
  const base = {
    schema_version: SCHEMA_VERSION,
    cohort_id: '2026-W49',
    video_id: 'dQw4w9WgXcQ',
    channel_id: 'UC_x5XG1OV2P6uZZ5FSM9Ttw',
    channel_handle: '@example',
    channel_title: 'Example Dev',
    channel_niche: 'developer tools',
    published_at: '2026-12-01T16:00:00.000Z',
    snapshot_at: '2026-12-01T17:12:00.000Z',
    duration_seconds: 842,
    title: 'Why Every Postgres Index Fails at 100M Rows',
    description: 'Short description.',
    thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    thumbnail_sha256: sha256Hex('thumb'),
    opening_hook: null,
    channel_history: [
      {
        video_id: 'abc12345678',
        title: 'Earlier Video',
        published_at: '2026-11-18T15:00:00.000Z',
        views_at_cutoff: 42100,
        read_at: '2026-12-01T15:00:00.000Z',
      },
    ],
  }
  return { ...base, input_hash: computeTrack1InputHash(base) }
}

describe('Schema validators', () => {
  test('accepts valid Track 1 manifest and rejects post-cutoff history leakage', () => {
    const valid = validTrack1Manifest()
    expect(validateTrack1ManifestRow(valid).ok).toBe(true)

    const leakedRead = {
      ...valid,
      channel_history: [
        {
          ...valid.channel_history[0]!,
          read_at: '2026-12-01T17:12:00.000Z', // equal to snapshot_at -> invalid
        },
      ],
    }
    const resRead = validateTrack1ManifestRow(leakedRead)
    expect(resRead.ok).toBe(false)
    if (!resRead.ok) {
      expect(resRead.errors.some((e) => e.field === 'channel_history[0].read_at')).toBe(true)
    }

    const withOrgId = { ...valid, organization_id: 'org_123' }
    const resOrg = validateTrack1ManifestRow(withOrgId)
    expect(resOrg.ok).toBe(false)
  })

  test('rejects Track 2 manifest containing winner_arm labels', () => {
    const base = {
      schema_version: SCHEMA_VERSION,
      pair_id: 'ab_0001',
      video_id: 'dQw4w9WgXcQ',
      channel_handle: '@example',
      source: 'wayback',
      modality: 'thumbnail',
      arm_a: {
        arm_id: 'a',
        title: 'Title A',
        thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        thumbnail_sha256: sha256Hex('a'),
      },
      arm_b: {
        arm_id: 'b',
        title: 'Title B',
        thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
        thumbnail_sha256: sha256Hex('b'),
      },
    }
    expect(validateTrack2ManifestRow(base).ok).toBe(true)

    const leaked = { ...base, winner_arm: 'a' }
    const res = validateTrack2ManifestRow(leaked)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors.some((e) => e.field === 'winner_arm')).toBe(true)
    }
  })

  test('validates outcomes, predictions, intervals, and private-field rejection', () => {
    expect(
      validateTrack1OutcomeRow({
        video_id: 'dQw4w9WgXcQ',
        channel_id: 'UC123',
        age_days: 30,
        views: 15000,
        rel: 0.42,
        read_at: '2026-12-31T16:00:00.000Z',
        view_rule_start: VIEW_RULE_START_ISO,
      }).ok,
    ).toBe(true)

    expect(
      validateTrack1OutcomeRow({
        video_id: 'dQw4w9WgXcQ',
        channel_id: 'UC123',
        age_days: 14, // invalid horizon
        views: 15000,
        rel: 0.42,
        read_at: '2026-12-15T16:00:00.000Z',
        view_rule_start: VIEW_RULE_START_ISO,
      }).ok,
    ).toBe(false)

    const validPred = {
      schema_version: SCHEMA_VERSION,
      cohort_id: '2026-W49',
      tier: 'T2_PACKAGE',
      entrant_id: 'hitfactor/avatar-l3.5',
      entrant_tier: 'specialized_system',
      video_id: 'dQw4w9WgXcQ',
      input_hash: sha256Hex('row'),
      score: 1.42,
      predicted_log_views_d30: 10.5,
      interval_lo80_d30: 10.0,
      interval_hi80_d30: 11.0,
      latency_ms: 420,
      cost_usd: 0.0012,
      scored_at: '2026-12-01T19:00:00.000Z',
    }
    expect(validateTrack1PredictionRow(validPred).ok).toBe(true)

    // Inverted interval fails
    expect(
      validateTrack1PredictionRow({
        ...validPred,
        interval_lo80_d30: 12.0,
        interval_hi80_d30: 11.0,
      }).ok,
    ).toBe(false)

    // Private prompt leakage fails
    expect(
      validateTrack1PredictionRow({
        ...validPred,
        raw_prompt: 'secret system prompt',
      }).ok,
    ).toBe(false)

    expect(
      validateTrack2OutcomeRow({ pair_id: 'ab_0001', winner_arm: 'b', margin: 0.12 }).ok,
    ).toBe(true)
    expect(
      validateTrack2PredictionRow({
        schema_version: SCHEMA_VERSION,
        pair_id: 'ab_0001',
        entrant_id: 'test/model',
        entrant_tier: 'zero_shot_llm',
        predicted_arm: 'tie',
        latency_ms: 100,
        cost_usd: 0.01,
        scored_at: '2026-12-01T19:00:00.000Z',
      }).ok,
    ).toBe(true)
  })

  test('validates commitment records and reports structured JSONL errors', () => {
    expect(
      validateCommitmentRecord({
        schema_version: SCHEMA_VERSION,
        cohort_id: '2026-W49',
        entrant_id: 'test/model',
        entrant_tier: 'zero_shot_llm',
        predictions_sha256: sha256Hex('preds'),
        prediction_count: 10,
        committed_at: '2026-12-02T00:00:00.000Z',
        status: 'FORWARD_VALID',
      }).ok,
    ).toBe(true)

    expect(
      validateCommitmentRecord({
        schema_version: SCHEMA_VERSION,
        cohort_id: '2026-W49',
        entrant_id: 'test/model',
        entrant_tier: 'zero_shot_llm',
        predictions_sha256: 'not-a-sha256',
        prediction_count: -1,
        committed_at: 'not-a-date',
      }).ok,
    ).toBe(false)

    expect(() =>
      parseJsonl('{"bad": true}\nnot-json\n', validateTrack2OutcomeRow, 'bad.jsonl'),
    ).toThrow(SchemaValidationError)
  })
})
