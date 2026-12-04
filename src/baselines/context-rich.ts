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
  type ChannelHistoryEntry,
  type Track1ManifestRow,
  type Track1PredictionRow,
  type Track1Tier,
  type Track2ManifestRow,
  type Track2PredictionRow,
} from '../schema.ts'
import { median } from '../stats.ts'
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
import { ZERO_SHOT_AB_SYSTEM_PROMPT } from './zero-shot.ts'

export const CONTEXT_RICH_SYSTEM_PROMPT = [
  'You are an expert YouTube audience strategist calibrated to a specific channel.',
  'Use the channel recent top performers and underperformers (captured strictly before publish) to judge whether the target video will beat or trail the channel median.',
  'Return strictly valid JSON: {"score": <number from 0 to 100>, "reason": "<one short sentence>"}.',
  '50 represents the channel median; higher scores predict breakout lift above median.',
].join(' ')

export interface SelectedHistoryContext {
  totalHistoryCount: number
  medianViews: number | null
  topVideos: ChannelHistoryEntry[]
  bottomVideos: ChannelHistoryEntry[]
}

/**
 * Selects top-K and bottom-K prior channel uploads strictly before snapshot_at.
 * Guarantees disjoint top and bottom lists when history is small.
 */
export function selectHistoryContext(
  row: Track1ManifestRow,
  topK = 5,
  bottomK = 5,
): SelectedHistoryContext {
  const snapshotMs = Date.parse(row.snapshot_at)
  const valid = row.channel_history.filter((entry) => {
    return (
      Date.parse(entry.read_at) < snapshotMs &&
      Date.parse(entry.published_at) < snapshotMs
    )
  })

  if (valid.length === 0) {
    return {
      totalHistoryCount: 0,
      medianViews: null,
      topVideos: [],
      bottomVideos: [],
    }
  }

  const byViewsDesc = valid
    .slice()
    .sort(
      (a, b) =>
        b.views_at_cutoff - a.views_at_cutoff ||
        (a.video_id < b.video_id ? -1 : a.video_id > b.video_id ? 1 : 0),
    )

  const topCount = Math.min(topK, Math.ceil(byViewsDesc.length / 2))
  const topVideos = byViewsDesc.slice(0, topCount)
  const remaining = byViewsDesc.slice(topCount)
  const bottomVideos = remaining
    .slice(Math.max(0, remaining.length - bottomK))
    .reverse()

  return {
    totalHistoryCount: valid.length,
    medianViews: median(valid.map((e) => e.views_at_cutoff)),
    topVideos,
    bottomVideos,
  }
}

export function buildContextRichTrack1Prompt(
  row: Track1ManifestRow,
  tier: Track1Tier,
  opts: { topK?: number; bottomK?: number } = {},
): string {
  const ctx = selectHistoryContext(row, opts.topK ?? 5, opts.bottomK ?? 5)
  const lines: string[] = [
    `Channel niche: ${row.channel_niche}`,
    `Channel: ${row.channel_title} (${row.channel_handle})`,
    `Prior uploads before snapshot: ${ctx.totalHistoryCount} (median views: ${ctx.medianViews !== null ? Math.round(ctx.medianViews).toLocaleString('en-US') : 'unknown'})`,
  ]

  if (ctx.topVideos.length > 0) {
    lines.push('Recent TOP channel videos:')
    for (const v of ctx.topVideos) {
      const pubDate = v.published_at.slice(0, 10)
      lines.push(
        `  - [${pubDate}] "${v.title}" (${Math.round(v.views_at_cutoff).toLocaleString('en-US')} views)`,
      )
    }
  }
  if (ctx.bottomVideos.length > 0) {
    lines.push('Recent BOTTOM channel videos:')
    for (const v of ctx.bottomVideos) {
      const pubDate = v.published_at.slice(0, 10)
      lines.push(
        `  - [${pubDate}] "${v.title}" (${Math.round(v.views_at_cutoff).toLocaleString('en-US')} views)`,
      )
    }
  }

  lines.push('--- Target Video ---')
  lines.push(
    `Planned duration: ${Math.round(row.duration_seconds / 60)} min (${row.duration_seconds}s)`,
  )
  lines.push(`Title: ${row.title}`)

  if (tier === 'T2_PACKAGE' || tier === 'T3_HOOK') {
    lines.push('Thumbnail: attached image (evaluate fit with top-performing channel packaging).')
  }
  if (tier === 'T3_HOOK') {
    lines.push(
      `Opening hook (first ~45s): ${row.opening_hook ?? '[not available]'}`,
    )
  }

  lines.push('Rate expected relative breakout performance from 0 to 100 as JSON.')
  return lines.join('\n')
}

export function buildContextRichTrack2Prompt(
  row: Track2ManifestRow,
  channelHistory?: readonly ChannelHistoryEntry[],
): string {
  const lines: string[] = [
    `Channel: ${row.channel_handle}`,
    `Test modality: ${row.modality}`,
  ]
  if (channelHistory && channelHistory.length > 0) {
    const sorted = channelHistory
      .slice()
      .sort((a, b) => b.views_at_cutoff - a.views_at_cutoff)
    const top = sorted.slice(0, 3)
    const bottom = sorted.slice(Math.max(top.length, sorted.length - 3)).reverse()
    lines.push('Channel reference top titles:')
    for (const v of top) {
      lines.push(`  - "${v.title}" (${Math.round(v.views_at_cutoff).toLocaleString('en-US')} views)`)
    }
    if (bottom.length > 0) {
      lines.push('Channel reference bottom titles:')
      for (const v of bottom) {
        lines.push(`  - "${v.title}" (${Math.round(v.views_at_cutoff).toLocaleString('en-US')} views)`)
      }
    }
  }
  lines.push(`Variant A title: ${row.arm_a.title}`)
  lines.push(`Variant B title: ${row.arm_b.title}`)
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

export interface ContextRichRunOptions {
  manifest: readonly Track1ManifestRow[]
  provider: LlmProvider
  model: string
  tier: Track1Tier
  entrantId?: string
  topK?: number
  bottomK?: number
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

export async function runContextRichBaseline(opts: ContextRichRunOptions): Promise<{
  predictions: Track1PredictionRow[]
  cacheHits: number
  apiCalls: number
  totalCostUsd: number
}> {
  const entrantId = opts.entrantId ?? `context-rich/${opts.provider}/${opts.model}`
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

      const promptText = buildContextRichTrack1Prompt(row, opts.tier, {
        topK: opts.topK,
        bottomK: opts.bottomK,
      })
      let response = await invokeProvider({
        provider: opts.provider,
        model: opts.model,
        systemPrompt: CONTEXT_RICH_SYSTEM_PROMPT,
        userPrompt: promptText,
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
          systemPrompt: CONTEXT_RICH_SYSTEM_PROMPT,
          userPrompt: `${promptText}\nRespond ONLY with JSON like {"score": 50, "reason": "short"}.`,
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
        entrant_tier: 'context_llm',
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

export async function runContextRichTrack2Baseline(opts: {
  manifest: readonly Track2ManifestRow[]
  historyByHandle?: ReadonlyMap<string, readonly ChannelHistoryEntry[]>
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
}): Promise<{
  predictions: Track2PredictionRow[]
  cacheHits: number
  apiCalls: number
  totalCostUsd: number
}> {
  const entrantId = opts.entrantId ?? `context-rich/${opts.provider}/${opts.model}`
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
      userPrompt: buildContextRichTrack2Prompt(
        row,
        opts.historyByHandle?.get(row.channel_handle),
      ),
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
      entrant_tier: 'context_llm',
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

export async function runContextRichCli(argv: readonly string[]): Promise<number> {
  const manifestPath = getFlag(argv, 'manifest')
  const provider = (getFlag(argv, 'provider') ?? 'anthropic') as LlmProvider
  const model = getFlag(argv, 'model') ?? 'claude-opus-5-5'
  const tier = (getFlag(argv, 'tier') ?? 'T2_PACKAGE') as Track1Tier
  const track = (getFlag(argv, 'track') ?? 'track1') as 'track1' | 'track2'
  const entrantId = getFlag(argv, 'entrant-id')
  const thumbsDir = getFlag(argv, 'thumbs-dir')
  const cachePath = getFlag(argv, 'cache')
  const outPath = getFlag(argv, 'out')
  const topK = Number.parseInt(getFlag(argv, 'top-k') ?? '5', 10)
  const bottomK = Number.parseInt(getFlag(argv, 'bottom-k') ?? '5', 10)
  const dryRun = argv.includes('--dry-run')

  if (!manifestPath) {
    console.error(
      'Usage: yt-bench baseline context-rich --manifest <path> [--provider anthropic|openai|openrouter|google|xai] [--model <id>] [--tier T1_TITLE|T2_PACKAGE|T3_HOOK] [--track track1|track2] [--top-k 5] [--bottom-k 5] [--thumbs-dir <dir>] [--cache <jsonl>] [--out <jsonl>] [--dry-run]',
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
      ? await runContextRichTrack2Baseline({
          manifest: parseJsonl(raw, validateTrack2ManifestRow, manifestPath),
          provider,
          model,
          entrantId,
          thumbsDir,
          cachePath,
          dryRun,
        })
      : await runContextRichBaseline({
          manifest: parseJsonl(raw, validateTrack1ManifestRow, manifestPath),
          provider,
          model,
          tier,
          entrantId,
          topK,
          bottomK,
          thumbsDir,
          cachePath,
          dryRun,
        })

  const jsonl = serializeJsonl<Track1PredictionRow | Track2PredictionRow>(result.predictions)
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, jsonl, 'utf8')
    console.log(
      `Wrote ${result.predictions.length} context-rich predictions to ${outPath} (cacheHits=${result.cacheHits}, apiCalls=${result.apiCalls}, estCost=$${result.totalCostUsd.toFixed(5)}, dryRun=${dryRun})`,
    )
  } else {
    process.stdout.write(jsonl)
  }
  return 0
}

if (import.meta.main) {
  runContextRichCli(process.argv.slice(2)).then((code) => process.exit(code))
}
