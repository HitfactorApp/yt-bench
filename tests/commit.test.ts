import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  computeTrack1PredictionsSha256,
  createTrack1Commitment,
  verifyTrack1Commitment,
} from '../src/commit.ts'
import {
  parseJsonl,
  validateTrack1ManifestRow,
  validateTrack1PredictionRow,
} from '../src/schema.ts'

const FIXTURES = join(import.meta.dir, '..', 'fixtures')

function loadFixtures() {
  const manifest = parseJsonl(
    readFileSync(join(FIXTURES, 'manifest-track1-2026-W49.jsonl'), 'utf8'),
    validateTrack1ManifestRow,
  )
  const preds = parseJsonl(
    readFileSync(join(FIXTURES, 'predictions-specialized-2026-W49.jsonl'), 'utf8'),
    validateTrack1PredictionRow,
  )
  return { manifest, preds }
}

describe('Commitment hashing and timing verification', () => {
  test('SHA-256 is invariant to prediction row ordering', () => {
    const { preds } = loadFixtures()
    const reversed = preds.slice().reverse()
    expect(computeTrack1PredictionsSha256(preds)).toBe(
      computeTrack1PredictionsSha256(reversed),
    )
  })

  test('verifies valid forward commitment within 72h and exact boundary', () => {
    const { manifest, preds } = loadFixtures()
    const earliestMs = Math.min(...manifest.map((m) => Date.parse(m.published_at)))
    const exactDeadline = new Date(earliestMs + 72 * 3600 * 1000).toISOString()

    const commitment = createTrack1Commitment({
      predictions: preds,
      manifest,
      committedAt: exactDeadline,
    })
    expect(commitment.status).toBe('FORWARD_VALID')

    const verified = verifyTrack1Commitment({
      commitment,
      predictions: preds,
      manifest,
    })
    expect(verified.valid).toBe(true)
    expect(verified.hashValid).toBe(true)
    expect(verified.forwardValid).toBe(true)
    expect(verified.status).toBe('FORWARD_VALID')
  })

  test('flags commitment after earliest_published_at + 72h as RETROSPECTIVE', () => {
    const { manifest, preds } = loadFixtures()
    const earliestMs = Math.min(...manifest.map((m) => Date.parse(m.published_at)))
    const oneSecondLate = new Date(earliestMs + 72 * 3600 * 1000 + 1000).toISOString()

    const commitment = createTrack1Commitment({
      predictions: preds,
      manifest,
      committedAt: oneSecondLate,
    })
    expect(commitment.status).toBe('RETROSPECTIVE')

    const verified = verifyTrack1Commitment({
      commitment,
      predictions: preds,
      manifest,
    })
    expect(verified.valid).toBe(true)
    expect(verified.forwardValid).toBe(false)
    expect(verified.status).toBe('RETROSPECTIVE')
    expect(verified.warnings.length).toBeGreaterThan(0)

    // Self-declaring FORWARD_VALID on a late commitment must fail verification
    const forged = { ...commitment, status: 'FORWARD_VALID' as const }
    const forgedCheck = verifyTrack1Commitment({
      commitment: forged,
      predictions: preds,
      manifest,
    })
    expect(forgedCheck.valid).toBe(false)
    expect(forgedCheck.status).toBe('RETROSPECTIVE')
  })

  test('detects tampered prediction scores', () => {
    const { manifest, preds } = loadFixtures()
    const commitment = createTrack1Commitment({
      predictions: preds,
      manifest,
      committedAt: '2026-12-02T00:00:00.000Z',
    })

    const tampered = preds.map((p, idx) =>
      idx === 0 ? { ...p, score: p.score + 0.01 } : p,
    )
    const verified = verifyTrack1Commitment({
      commitment,
      predictions: tampered,
      manifest,
    })
    expect(verified.valid).toBe(false)
    expect(verified.hashValid).toBe(false)
  })

  test('rejects backdated committed_at when gitCommittedAt is later', () => {
    const { manifest, preds } = loadFixtures()
    const commitment = createTrack1Commitment({
      predictions: preds,
      manifest,
      committedAt: '2026-12-01T18:00:00.000Z',
    })
    const verified = verifyTrack1Commitment({
      commitment,
      predictions: preds,
      manifest,
      gitCommittedAt: '2026-12-05T18:00:00.000Z',
    })
    expect(verified.valid).toBe(false)
    expect(verified.errors.some((e) => e.includes('Backdated'))).toBe(true)
  })
})
