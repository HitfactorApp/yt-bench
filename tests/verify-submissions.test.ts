import { describe, expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { verifySubmissionsTree } from '../src/verify-submissions.ts'

const PKG_ROOT = resolve(import.meta.dir, '..')
const FIXTURES = join(PKG_ROOT, 'fixtures')

describe('verifySubmissionsTree', () => {
  test('succeeds cleanly when submissions directory does not exist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yt-bench-verify-empty-'))
    try {
      const report = verifySubmissionsTree(dir)
      expect(report.checked).toBe(0)
      expect(report.passed).toBe(0)
      expect(report.failed).toBe(0)
      expect(report.errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('verifies valid Track 1 and Track 2 submissions and scores resolved cohorts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yt-bench-verify-ok-'))
    try {
      mkdirSync(join(dir, 'cohorts', '2026-W49'), { recursive: true })
      copyFileSync(join(FIXTURES, 'manifest-track1-2026-W49.jsonl'), join(dir, 'cohorts', '2026-W49', 'manifest-track1-2026-W49.jsonl'))
      copyFileSync(join(FIXTURES, 'outcomes-track1-d30.jsonl'), join(dir, 'cohorts', '2026-W49', 'outcomes-track1-d30.jsonl'))

      mkdirSync(join(dir, 'cohorts', 'track2-ab-v1'), { recursive: true })
      copyFileSync(join(FIXTURES, 'manifest-track2-ab.jsonl'), join(dir, 'cohorts', 'track2-ab-v1', 'manifest-track2-ab.jsonl'))
      copyFileSync(join(FIXTURES, 'outcomes-track2-ab.jsonl'), join(dir, 'cohorts', 'track2-ab-v1', 'outcomes-track2-ab.jsonl'))

      mkdirSync(join(dir, 'submissions', '2026-W49', 'specialized'), { recursive: true })
      copyFileSync(
        join(FIXTURES, 'predictions-specialized-2026-W49.jsonl'),
        join(dir, 'submissions', '2026-W49', 'specialized', 'predictions-specialized-2026-W49.jsonl'),
      )
      copyFileSync(
        join(FIXTURES, 'commitment-specialized-2026-W49.json'),
        join(dir, 'submissions', '2026-W49', 'specialized', 'commitment.json'),
      )

      mkdirSync(join(dir, 'submissions', 'track2-ab', 'specialized'), { recursive: true })
      copyFileSync(
        join(FIXTURES, 'predictions-ab-specialized.jsonl'),
        join(dir, 'submissions', 'track2-ab', 'specialized', 'predictions-ab-specialized.jsonl'),
      )
      copyFileSync(
        join(FIXTURES, 'commitment-ab-specialized.json'),
        join(dir, 'submissions', 'track2-ab', 'specialized', 'commitment.json'),
      )

      const report = verifySubmissionsTree(dir)
      expect(report.checked).toBe(2)
      expect(report.passed).toBe(2)
      expect(report.failed).toBe(0)
      expect(report.errors).toEqual([])
      expect(report.scoredCohorts.some((c) => c.track === 'track1' && c.horizon === 'd30')).toBe(true)
      expect(report.scoredCohorts.some((c) => c.track === 'track2' && c.horizon === 'ab')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects submissions with tampered prediction scores', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yt-bench-verify-bad-'))
    try {
      mkdirSync(join(dir, 'cohorts', '2026-W49'), { recursive: true })
      copyFileSync(join(FIXTURES, 'manifest-track1-2026-W49.jsonl'), join(dir, 'cohorts', '2026-W49', 'manifest-track1-2026-W49.jsonl'))
      mkdirSync(join(dir, 'submissions', '2026-W49', 'tampered'), { recursive: true })
      const lines = readFileSync(join(FIXTURES, 'predictions-specialized-2026-W49.jsonl'), 'utf8').trim().split('\n')
      const first = JSON.parse(lines[0]!) as Record<string, unknown>
      first.score = Number(first.score) + 99
      lines[0] = JSON.stringify(first)
      writeFileSync(
        join(dir, 'submissions', '2026-W49', 'tampered', 'predictions-specialized-2026-W49.jsonl'),
        `${lines.join('\n')}\n`,
        'utf8',
      )
      copyFileSync(
        join(FIXTURES, 'commitment-specialized-2026-W49.json'),
        join(dir, 'submissions', '2026-W49', 'tampered', 'commitment.json'),
      )

      const report = verifySubmissionsTree(dir)
      expect(report.checked).toBe(1)
      expect(report.passed).toBe(0)
      expect(report.failed).toBe(1)
      expect(report.errors.some((e) => e.includes('SHA-256 mismatch'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
