#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  SCHEMA_VERSION,
  TRACK1_TIERS,
  parseJsonl,
  serializeJsonl,
  validateTrack1ManifestRow,
  validateTrack2ManifestRow,
  type Track1ManifestRow,
  type Track1PredictionRow,
  type Track1Tier,
  type Track2ManifestRow,
  type Track2PredictionRow,
} from '../schema.ts'
import type { FetchLike } from '../fetch-thumbs.ts'
import {
  AppendOnlyJsonlCache,
  invokeProvider,
  loadLocalImageAttachment,
  parseAbChoiceFromText,
  parseScoreFromText,
  type ImageAttachment,
  type LlmProvider,
  type ReasoningEffort,
} from './providers.ts'

export const ZERO_SHOT_SYSTEM_PROMPT = [
  'You are an expert YouTube audience strategist.',
  'Predict how well a video will perform relative to other uploads on its channel.',
  'Return strictly valid JSON: {"score": <number from 0 to 100>, "reason": "<one short sentence>"}.',
  'Higher scores mean stronger expected breakout performance above the channel median.',
].join(' ')

export const ZERO_SHOT_AB_SYSTEM_PROMPT = [
  'You are an expert YouTube packaging strategist.',
  'Given two candidate packaging variants (Variant A and Variant B) for the same video, pick which variant wins higher watch-time share and clicks.',
  'Return strictly valid JSON: {"winner": "a" | "b" | "tie", "confidence": <0 to 1>, "reason": "<one short sentence>"}.',
].join(' ')

export function buildZeroShotTrack1Prompt(
  row: Track1ManifestRow,
  tier: Track1Tier,
): string {
  const lines: string[] = [
    `Channel niche: ${row.channel_niche}`,
    `Channel: ${row.channel_title} (${row.channel_handle})`,
    `Planned duration: ${Math.round(row.duration_seconds / 60)} min (${row.duration_seconds}s)`,
    `Title: ${row.title}`,
  ]

  if (tier === 'T2_PACKAGE' || tier === 'T3_HOOK') {
    lines.push('Thumbnail: attached image (evaluate visual clarity, contrast, and curiosity).')
  }
  if (tier === 'T3_HOOK') {
    lines.push(
      `Opening hook (first ~45s): ${row.opening_hook ?? '[not available]'}`,
    )
  }

  lines.push('Rate expected relative breakout performance from 0 to 100 as JSON.')
  return lines.join('\n')
}

export function buildZeroShotTrack2Prompt(row: Track2ManifestRow): string {
  const lines: string[] = [
    `Channel: ${row.channel_handle}`,
    `Test modality: ${row.modality}`,
    `Variant A title: ${row.arm_a.title}`,
    `Variant B title: ${row.arm_b.title}`,
  ]
  if (row.modality === 'thumbnail' || row.modality === 'both') {
    lines.push('Thumbnails: first attached image is Variant A, second attached image is Variant B.')
  }
  lines.push('Predict the winning variant ("a", "b", or "tie") as JSON.')
  return lines.join('\n')
}

function findThumbImage(
  thumbsDir: string | undefined,
  key: string,
): ImageAttachment | null {
  if (!thumbsDir) return null
  for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
    const img = loadLocalImageAttachment(join(thumbsDir, `${key}${ext}`))
    if (img) return img
  }
  return null
}

export interface ZeroShotRunOptions {
  manifest: readonly Track1ManifestRow[]
  provider: LlmProvider
  model: string
  tier: Track1Tier
  entrantId?: string
  thumbsDir?: string
  cachePath?: string
  dryRun?: boolean
  reasoningEffort?: ReasoningEffort
  concurrency?: number
  apiKey?: string
  baseUrl?: string
  fetchFn?: FetchLike
  now?: () => string
}

export interface BaselineRunResult<T> {
  predictions: T[]
  cacheHits: number
  apiCalls: number
  totalCostUsd: number
}

export async function runZeroShotBaseline(
  opts: ZeroShotRunOptions,
): Promise<BaselineRunResult<Track1PredictionRow>> {
  const entrantId = opts.entrantId ?? `zero-shot/${opts.provider}/${opts.model}`
  const cache = new AppendOnlyJsonlCache<Track1PredictionRow>(opts.cachePath)
  const now = opts.now ?? (() => new Date().toISOString())
  const concurrency = Math.max(1, opts.concurrency ?? 1)

  const predictions: Track1PredictionRow[] = new Array(opts.manifest.length)
  let cacheHits = 0
  let apiCalls = 0
  let totalCostUsd = 0
  let nextIdx = 0

  async function worker() {
    while (true) {
      const idx = nextIdx++
      if (idx >= opts.manifest.length) return
      const row = opts.manifest[idx]!
      const cacheKey = `${entrantId}|${opts.tier}|${row.video_id}|${row.input_hash}`
      const cached = cache.get(cacheKey)
      if (cached) {
        predictions[idx] = cached
        cacheHits++
        continue
      }

      const images: ImageAttachment[] = []
      if (opts.tier === 'T2_PACKAGE' || opts.tier === 'T3_HOOK') {
        const img = findThumbImage(opts.thumbsDir, row.video_id)
        if (!img && opts.thumbsDir && !opts.dryRun) {
          throw new Error(
            `Missing thumbnail image for ${row.video_id} in ${opts.thumbsDir} (required for ${opts.tier})`,
          )
        }
        if (img) images.push(img)
      }

      let response = await invokeProvider({
        provider: opts.provider,
        model: opts.model,
        systemPrompt: ZERO_SHOT_SYSTEM_PROMPT,
        userPrompt: buildZeroShotTrack1Prompt(row, opts.tier),
        images,
        reasoningEffort: opts.reasoningEffort,
        dryRun: opts.dryRun,
        dryRunSeedKey: `${entrantId}:${opts.tier}:${row.video_id}`,
        apiKey: opts.apiKey,
        baseUrl: opts.baseUrl,
        fetchFn: opts.fetchFn,
      })

      let score: number
      try {
        score = parseScoreFromText(response.text)
      } catch {
        response = await invokeProvider({
          provider: opts.provider,
          model: opts.model,
          systemPrompt: ZERO_SHOT_SYSTEM_PROMPT,
          userPrompt: `${buildZeroShotTrack1Prompt(row, opts.tier)}\nRespond ONLY with JSON like {"score": 50, "reason": "short"}.`,
          images,
          reasoningEffort: opts.reasoningEffort,
          dryRun: opts.dryRun,
          dryRunSeedKey: `${entrantId}:${opts.tier}:${row.video_id}:retry`,
          apiKey: opts.apiKey,
          baseUrl: opts.baseUrl,
          fetchFn: opts.fetchFn,
        })
        score = parseScoreFromText(response.text)
      }
      const pred: Track1PredictionRow = {
        schema_version: SCHEMA_VERSION,
        cohort_id: row.cohort_id,
        tier: opts.tier,
        entrant_id: entrantId,
        entrant_tier: 'zero_shot_llm',
        video_id: row.video_id,
        input_hash: row.input_hash,
        score,
        predicted_log_views_d30: null,
        interval_lo80_d30: null,
        interval_hi80_d30: null,
        latency_ms: response.latencyMs,
        cost_usd: response.costUsd,
        scored_at: now(),
      }

      cache.set(cacheKey, pred)
      predictions[idx] = pred
      apiCalls++
      totalCostUsd += response.costUsd
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, opts.manifest.length)) }, () => worker()))

  return { predictions, cacheHits, apiCalls, totalCostUsd }
}

export interface ZeroShotTrack2RunOptions {
  manifest: readonly Track2ManifestRow[]
  provider: LlmProvider
  model: string
  entrantId?: string
  thumbsDir?: string
  cachePath?: string
  dryRun?: boolean
  apiKey?: string
  baseUrl?: string
  fetchFn?: FetchLike
  now?: () => string
}

export async function runZeroShotTrack2Baseline(
  opts: ZeroShotTrack2RunOptions,
): Promise<BaselineRunResult<Track2PredictionRow>> {
  const entrantId = opts.entrantId ?? `zero-shot/${opts.provider}/${opts.model}`
  const cache = new AppendOnlyJsonlCache<Track2PredictionRow>(opts.cachePath)
  const now = opts.now ?? (() => new Date().toISOString())

  const predictions: Track2PredictionRow[] = []
  let cacheHits = 0
  let apiCalls = 0
  let totalCostUsd = 0

  for (const row of opts.manifest) {
    const cacheKey = `${entrantId}|track2|${row.pair_id}|${row.input_hash ?? 'nohash'}`
    const cached = cache.get(cacheKey)
    if (cached) {
      predictions.push(cached)
      cacheHits++
      continue
    }

    const images: ImageAttachment[] = []
    if (row.modality === 'thumbnail' || row.modality === 'both') {
      const imgA = findThumbImage(opts.thumbsDir, `${row.pair_id}_${row.arm_a.arm_id}`)
      const imgB = findThumbImage(opts.thumbsDir, `${row.pair_id}_${row.arm_b.arm_id}`)
      if (imgA) images.push(imgA)
      if (imgB) images.push(imgB)
    }

    const response = await invokeProvider({
      provider: opts.provider,
      model: opts.model,
      systemPrompt: ZERO_SHOT_AB_SYSTEM_PROMPT,
      userPrompt: buildZeroShotTrack2Prompt(row),
      images,
      dryRun: opts.dryRun,
      dryRunSeedKey: `${entrantId}:track2:${row.pair_id}`,
      apiKey: opts.apiKey,
      baseUrl: opts.baseUrl,
      fetchFn: opts.fetchFn,
    })

    const parsed = parseAbChoiceFromText(response.text)
    const pred: Track2PredictionRow = {
      schema_version: SCHEMA_VERSION,
      pair_id: row.pair_id,
      video_id: row.video_id,
      entrant_id: entrantId,
      entrant_tier: 'zero_shot_llm',
      predicted_arm: parsed.winner,
      ...(row.input_hash ? { input_hash: row.input_hash } : {}),
      confidence: parsed.confidence,
      latency_ms: response.latencyMs,
      cost_usd: response.costUsd,
      scored_at: now(),
    }

    cache.set(cacheKey, pred)
    predictions.push(pred)
    apiCalls++
    totalCostUsd += response.costUsd
  }

  return { predictions, cacheHits, apiCalls, totalCostUsd }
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

export async function runZeroShotCli(argv: readonly string[]): Promise<number> {
  const manifestPath = getFlag(argv, 'manifest')
  const provider = (getFlag(argv, 'provider') ?? 'anthropic') as LlmProvider
  const model = getFlag(argv, 'model') ?? 'claude-opus-5-5'
  const tier = (getFlag(argv, 'tier') ?? 'T2_PACKAGE') as Track1Tier
  const track = (getFlag(argv, 'track') ?? 'track1') as 'track1' | 'track2'
  const entrantId = getFlag(argv, 'entrant-id')
  const thumbsDir = getFlag(argv, 'thumbs-dir')
  const cachePath = getFlag(argv, 'cache')
  const outPath = getFlag(argv, 'out')
  const dryRun = argv.includes('--dry-run')

  if (!manifestPath) {
    console.error(
      'Usage: yt-bench baseline zero-shot --manifest <path> [--provider anthropic|openai|openrouter|google|xai] [--model <id>] [--tier T1_TITLE|T2_PACKAGE|T3_HOOK] [--track track1|track2] [--thumbs-dir <dir>] [--cache <jsonl>] [--out <jsonl>] [--dry-run]',
    )
    return 1
  }

  if (track === 'track1' && !TRACK1_TIERS.includes(tier)) {
    console.error(`Invalid --tier "${tier}". Expected one of: ${TRACK1_TIERS.join(', ')}`)
    return 1
  }

  const raw = readFileSync(manifestPath, 'utf8')
  const result =
    track === 'track2'
      ? await runZeroShotTrack2Baseline({
          manifest: parseJsonl(raw, validateTrack2ManifestRow, manifestPath),
          provider,
          model,
          entrantId,
          thumbsDir,
          cachePath,
          dryRun,
        })
      : await runZeroShotBaseline({
          manifest: parseJsonl(raw, validateTrack1ManifestRow, manifestPath),
          provider,
          model,
          tier,
          entrantId,
          thumbsDir,
          cachePath,
          dryRun,
        })

  const jsonl = serializeJsonl<Track1PredictionRow | Track2PredictionRow>(result.predictions)
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, jsonl, 'utf8')
    console.log(
      `Wrote ${result.predictions.length} zero-shot predictions to ${outPath} (cacheHits=${result.cacheHits}, apiCalls=${result.apiCalls}, estCost=$${result.totalCostUsd.toFixed(5)}, dryRun=${dryRun})`,
    )
  } else {
    process.stdout.write(jsonl)
  }
  return 0
}

if (import.meta.main) {
  runZeroShotCli(process.argv.slice(2)).then((code) => process.exit(code))
}
