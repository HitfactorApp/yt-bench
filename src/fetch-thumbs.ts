#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import {
  parseJsonl,
  sha256Hex,
  validateTrack1ManifestRow,
  validateTrack2ManifestRow,
  type Track1ManifestRow,
  type Track2ManifestRow,
} from './schema.ts'

export interface ThumbnailTarget {
  key: string
  url: string
  expectedSha256: string
}

export interface ThumbnailItemResult {
  key: string
  url: string
  filePath: string
  status: 'cached' | 'downloaded' | 'mismatched' | 'failed' | 'missing'
  expectedSha256: string
  actualSha256: string | null
  error?: string
}

export interface FetchThumbnailsSummary {
  total: number
  cached: number
  downloaded: number
  verified: number
  mismatched: number
  failed: number
  missing: number
  items: ThumbnailItemResult[]
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

export function extractTrack1ThumbnailTargets(
  manifest: readonly Track1ManifestRow[],
): ThumbnailTarget[] {
  const seen = new Set<string>()
  const targets: ThumbnailTarget[] = []
  for (const row of manifest) {
    if (seen.has(row.video_id)) continue
    seen.add(row.video_id)
    targets.push({
      key: row.video_id,
      url: row.thumbnail_url,
      expectedSha256: row.thumbnail_sha256.toLowerCase(),
    })
  }
  return targets
}

export function extractTrack2ThumbnailTargets(
  manifest: readonly Track2ManifestRow[],
): ThumbnailTarget[] {
  const targets: ThumbnailTarget[] = []
  const seen = new Set<string>()
  for (const row of manifest) {
    for (const arm of [row.arm_a, row.arm_b]) {
      if (!arm.thumbnail_url || !arm.thumbnail_sha256) continue
      const key = `${row.pair_id}_${arm.arm_id}`
      if (seen.has(key)) continue
      seen.add(key)
      targets.push({
        key,
        url: arm.thumbnail_url,
        expectedSha256: arm.thumbnail_sha256.toLowerCase(),
      })
    }
  }
  return targets
}

function inferImageExt(url: string): string {
  try {
    const ext = extname(new URL(url).pathname).toLowerCase()
    if (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp') {
      return ext
    }
  } catch {
    // Fallback to .jpg
  }
  return '.jpg'
}

export function thumbnailFilePath(outDir: string, target: ThumbnailTarget): string {
  return join(outDir, `${target.key}${inferImageExt(target.url)}`)
}

export async function fetchAndVerifyThumbnails(opts: {
  targets: readonly ThumbnailTarget[]
  outDir: string
  concurrency?: number
  verifyOnly?: boolean
  fetchFn?: FetchLike
}): Promise<FetchThumbnailsSummary> {
  const outDir = opts.outDir
  const concurrency = Math.max(1, opts.concurrency ?? 8)
  const verifyOnly = opts.verifyOnly ?? false
  const fetchFn: FetchLike = opts.fetchFn ?? ((input, init) => globalThis.fetch(input, init))

  if (!verifyOnly) {
    mkdirSync(outDir, { recursive: true })
  }

  const results: ThumbnailItemResult[] = new Array(opts.targets.length)
  let nextIdx = 0

  const worker = async () => {
    while (true) {
      const idx = nextIdx++
      if (idx >= opts.targets.length) return
      const target = opts.targets[idx]!
      const filePath = thumbnailFilePath(outDir, target)

      if (existsSync(filePath)) {
        const bytes = readFileSync(filePath)
        const actual = sha256Hex(bytes)
        if (actual === target.expectedSha256) {
          results[idx] = {
            key: target.key,
            url: target.url,
            filePath,
            status: 'cached',
            expectedSha256: target.expectedSha256,
            actualSha256: actual,
          }
          continue
        }
        if (verifyOnly) {
          results[idx] = {
            key: target.key,
            url: target.url,
            filePath,
            status: 'mismatched',
            expectedSha256: target.expectedSha256,
            actualSha256: actual,
            error: 'Local cached file SHA-256 does not match manifest.',
          }
          continue
        }
      } else if (verifyOnly) {
        results[idx] = {
          key: target.key,
          url: target.url,
          filePath,
          status: 'missing',
          expectedSha256: target.expectedSha256,
          actualSha256: null,
          error: 'Thumbnail file missing on disk.',
        }
        continue
      }

      try {
        const response = await fetchFn(target.url)
        if (!response.ok) {
          results[idx] = {
            key: target.key,
            url: target.url,
            filePath,
            status: 'failed',
            expectedSha256: target.expectedSha256,
            actualSha256: null,
            error: `HTTP ${response.status} ${response.statusText}`,
          }
          continue
        }
        const bytes = new Uint8Array(await response.arrayBuffer())
        const actual = sha256Hex(bytes)
        if (actual !== target.expectedSha256) {
          results[idx] = {
            key: target.key,
            url: target.url,
            filePath,
            status: 'mismatched',
            expectedSha256: target.expectedSha256,
            actualSha256: actual,
            error: `SHA-256 mismatch: expected ${target.expectedSha256}, got ${actual}`,
          }
          continue
        }
        writeFileSync(filePath, bytes)
        results[idx] = {
          key: target.key,
          url: target.url,
          filePath,
          status: 'downloaded',
          expectedSha256: target.expectedSha256,
          actualSha256: actual,
        }
      } catch (err) {
        results[idx] = {
          key: target.key,
          url: target.url,
          filePath,
          status: 'failed',
          expectedSha256: target.expectedSha256,
          actualSha256: null,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, opts.targets.length)) },
    () => worker(),
  )
  await Promise.all(workers)

  let cached = 0
  let downloaded = 0
  let mismatched = 0
  let failed = 0
  let missing = 0
  for (const r of results) {
    if (r.status === 'cached') cached++
    else if (r.status === 'downloaded') downloaded++
    else if (r.status === 'mismatched') mismatched++
    else if (r.status === 'failed') failed++
    else if (r.status === 'missing') missing++
  }

  return {
    total: results.length,
    cached,
    downloaded,
    verified: cached + downloaded,
    mismatched,
    failed,
    missing,
    items: results,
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

export async function runFetchThumbsCli(argv: readonly string[]): Promise<number> {
  const manifestPath = getFlag(argv, 'manifest')
  const outDir = getFlag(argv, 'out-dir') ?? '.yt-bench-thumbs'
  const track = (getFlag(argv, 'track') ?? 'track1') as 'track1' | 'track2'
  const concurrency = Number.parseInt(getFlag(argv, 'concurrency') ?? '8', 10)
  const verifyOnly = argv.includes('--verify-only')

  if (!manifestPath) {
    console.error(
      'Usage: yt-bench fetch-thumbs --manifest <path> [--out-dir <dir>] [--track track1|track2] [--verify-only] [--concurrency 8]',
    )
    return 1
  }

  const raw = readFileSync(manifestPath, 'utf8')
  const targets =
    track === 'track2'
      ? extractTrack2ThumbnailTargets(
          parseJsonl(raw, validateTrack2ManifestRow, manifestPath),
        )
      : extractTrack1ThumbnailTargets(
          parseJsonl(raw, validateTrack1ManifestRow, manifestPath),
        )

  const summary = await fetchAndVerifyThumbnails({
    targets,
    outDir,
    concurrency,
    verifyOnly,
  })

  console.log(
    JSON.stringify(
      {
        total: summary.total,
        verified: summary.verified,
        cached: summary.cached,
        downloaded: summary.downloaded,
        mismatched: summary.mismatched,
        failed: summary.failed,
        missing: summary.missing,
      },
      null,
      2,
    ),
  )

  return summary.mismatched > 0 || summary.failed > 0 || summary.missing > 0 ? 1 : 0
}

if (import.meta.main) {
  runFetchThumbsCli(process.argv.slice(2)).then((code) => process.exit(code))
}
