import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildContextRichTrack1Prompt,
  runContextRichBaseline,
  selectHistoryContext,
} from '../src/baselines/context-rich.ts'
import {
  DEFAULT_BENCHMARK_SLATE,
  MODEL_PRICING_CATALOG,
  buildAnthropicPayload,
  buildGooglePayload,
  buildOpenAiPayload,
  estimateCostUsd,
  invokeProvider,
  parseAbChoiceFromText,
  parseScoreFromText,
} from '../src/baselines/providers.ts'
import {
  buildZeroShotTrack1Prompt,
  runZeroShotBaseline,
  runZeroShotTrack2Baseline,
} from '../src/baselines/zero-shot.ts'
import {
  parseJsonl,
  validateTrack1ManifestRow,
  validateTrack1PredictionRow,
  validateTrack2ManifestRow,
  validateTrack2PredictionRow,
} from '../src/schema.ts'
import type { FetchLike } from '../src/fetch-thumbs.ts'

const FIXTURES = join(import.meta.dir, '..', 'fixtures')

function loadSampleManifests() {
  const m1 = parseJsonl(
    readFileSync(join(FIXTURES, 'manifest-track1-2026-W49.jsonl'), 'utf8'),
    validateTrack1ManifestRow,
  ).slice(0, 4)
  const m2 = parseJsonl(
    readFileSync(join(FIXTURES, 'manifest-track2-ab.jsonl'), 'utf8'),
    validateTrack2ManifestRow,
  ).slice(0, 3)
  return { m1, m2 }
}

describe('Zero-shot and context-rich prompt construction', () => {
  test('zero-shot excludes channel_history and scopes opening_hook to T3_HOOK', () => {
    const { m1 } = loadSampleManifests()
    const rowWithHook = m1.find((r) => r.opening_hook !== null)!
    const pT1 = buildZeroShotTrack1Prompt(rowWithHook, 'T1_TITLE')
    const pT2 = buildZeroShotTrack1Prompt(rowWithHook, 'T2_PACKAGE')
    const pT3 = buildZeroShotTrack1Prompt(rowWithHook, 'T3_HOOK')

    expect(pT1).toContain(rowWithHook.title)
    expect(pT1).not.toContain('Archive Episode')
    expect(pT1).not.toContain('Thumbnail:')
    expect(pT2).toContain('Thumbnail:')
    expect(pT2).not.toContain(rowWithHook.opening_hook!)
    expect(pT3).toContain(rowWithHook.opening_hook!)
  })

  test('context-rich selects top and bottom channel_history entries strictly before snapshot', () => {
    const { m1 } = loadSampleManifests()
    const row = m1[0]!
    const ctx = selectHistoryContext(row, 2, 2)
    expect(ctx.topVideos.length).toBe(2)
    expect(ctx.bottomVideos.length).toBe(2)
    expect(ctx.topVideos[0]!.views_at_cutoff).toBeGreaterThan(
      ctx.bottomVideos[0]!.views_at_cutoff,
    )

    const prompt = buildContextRichTrack1Prompt(row, 'T2_PACKAGE', { topK: 2, bottomK: 2 })
    expect(prompt).toContain('Recent TOP channel videos:')
    expect(prompt).toContain('Recent BOTTOM channel videos:')
    expect(prompt).toContain(ctx.topVideos[0]!.title)
    expect(prompt).toContain(ctx.bottomVideos[0]!.title)
  })
})

describe('Provider adapters, parsing, caching, and dry-run', () => {
  test('formats payloads for Anthropic, OpenAI/OpenRouter, and Google with vision images', async () => {
    const reqBase = {
      model: 'claude-opus-4-8',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      images: [{ mediaType: 'image/jpeg' as const, base64: 'AAAA' }],
    }

    const anth = buildAnthropicPayload({ ...reqBase, provider: 'anthropic' })
    expect(anth.system).toBe('sys')
    expect(Array.isArray((anth.messages as Array<{ content: unknown[] }>)[0]!.content)).toBe(true)

    const oai = buildOpenAiPayload({ ...reqBase, provider: 'openai', model: 'gpt-5.5' })
    expect((oai.messages as unknown[]).length).toBe(2)

    const goog = buildGooglePayload({
      ...reqBase,
      provider: 'google',
      model: 'gemini-2.5-pro',
    })
    expect(goog.contents).toBeDefined()

    // Mocked provider calls for all 3 API shapes (zero real network traffic)
    const mockAnthropic: FetchLike = async () =>
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: '{"score": 78.5, "reason": "Strong curiosity"}' }],
          usage: { input_tokens: 1000, output_tokens: 20 },
        }),
        { status: 200 },
      )
    const rAnth = await invokeProvider({
      ...reqBase,
      provider: 'anthropic',
      apiKey: 'test-key',
      fetchFn: mockAnthropic,
    })
    expect(parseScoreFromText(rAnth.text)).toBe(78.5)
    expect(rAnth.costUsd).toBeCloseTo(
      estimateCostUsd('anthropic', 'claude-opus-4-8', 1000, 20),
      10,
    )

    const mockOpenRouter: FetchLike = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"winner": "b", "confidence": 0.81}' } }],
          usage: { prompt_tokens: 900, completion_tokens: 18 },
        }),
        { status: 200 },
      )
    const rOr = await invokeProvider({
      ...reqBase,
      provider: 'openrouter',
      model: 'openai/gpt-5.5',
      apiKey: 'test-key',
      fetchFn: mockOpenRouter,
    })
    expect(parseAbChoiceFromText(rOr.text)).toEqual({ winner: 'b', confidence: 0.81 })

    const mockGoogle: FetchLike = async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"score": 64}' }] } }],
          usageMetadata: { promptTokenCount: 800, candidatesTokenCount: 12 },
        }),
        { status: 200 },
      )
    const rGoog = await invokeProvider({
      ...reqBase,
      provider: 'google',
      model: 'gemini-2.5-pro',
      apiKey: 'test-key',
      fetchFn: mockGoogle,
    })
    expect(parseScoreFromText(rGoog.text)).toBe(64)
  })

  test('dry-run emits schema-valid predictions and append-only cache prevents re-scoring', async () => {
    const { m1, m2 } = loadSampleManifests()
    const dir = mkdtempSync(join(tmpdir(), 'yt-bench-cache-'))
    try {
      const cachePath = join(dir, 'cache.jsonl')
      const r1 = await runZeroShotBaseline({
        manifest: m1,
        provider: 'anthropic',
        model: 'claude-opus-4-8',
        tier: 'T2_PACKAGE',
        cachePath,
        dryRun: true,
      })
      expect(r1.predictions.length).toBe(4)
      expect(r1.apiCalls).toBe(4)
      expect(r1.cacheHits).toBe(0)
      for (const pred of r1.predictions) {
        expect(validateTrack1PredictionRow(pred).ok).toBe(true)
        expect(pred.entrant_tier).toBe('zero_shot_llm')
      }

      // Second run reloads append-only JSONL cache -> 100% cache hits
      const r2 = await runZeroShotBaseline({
        manifest: m1,
        provider: 'anthropic',
        model: 'claude-opus-4-8',
        tier: 'T2_PACKAGE',
        cachePath,
        dryRun: true,
      })
      expect(r2.apiCalls).toBe(0)
      expect(r2.cacheHits).toBe(4)
      expect(r2.predictions).toEqual(r1.predictions)

      // Context-rich dry-run
      const ctxRun = await runContextRichBaseline({
        manifest: m1,
        provider: 'google',
        model: 'gemini-2.5-pro',
        tier: 'T2_PACKAGE',
        dryRun: true,
      })
      expect(ctxRun.predictions.length).toBe(4)
      for (const pred of ctxRun.predictions) {
        expect(validateTrack1PredictionRow(pred).ok).toBe(true)
        expect(pred.entrant_tier).toBe('context_llm')
      }

      // Track 2 dry-run
      const abRun = await runZeroShotTrack2Baseline({
        manifest: m2,
        provider: 'openai',
        model: 'gpt-6.2-sol',
        dryRun: true,
      })
      expect(abRun.predictions.length).toBe(3)
      for (const pred of abRun.predictions) {
        expect(validateTrack2PredictionRow(pred).ok).toBe(true)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('prices current frontier and open-weight slate and adds thinking room for Opus 5.5', async () => {
    for (const model of DEFAULT_BENCHMARK_SLATE) {
      expect(MODEL_PRICING_CATALOG[model]).toBeDefined()
    }
    expect(estimateCostUsd('anthropic', 'claude-opus-5-5', 1_000_000, 1_000_000)).toBeCloseTo(24, 5)
    expect(estimateCostUsd('anthropic', 'claude-fable-5-2', 1_000_000, 1_000_000)).toBeCloseTo(48, 5)
    expect(estimateCostUsd('openrouter', 'openai/gpt-6.2-sol', 1_000_000, 1_000_000)).toBeCloseTo(12, 5)
    expect(estimateCostUsd('openrouter', 'openai/gpt-6-astra', 1_000_000, 1_000_000)).toBeCloseTo(60, 5)
    expect(estimateCostUsd('openrouter', 'google/gemini-4-neon', 1_000_000, 1_000_000)).toBeCloseTo(18, 5)

    const opusPayload = buildAnthropicPayload({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxTokens: 256,
      temperature: 0.2,
    })
    expect(opusPayload.max_tokens).toBe(1756)
    expect(opusPayload.thinking).toEqual({ type: 'adaptive' })
    expect(opusPayload.output_config).toEqual({ effort: 'low' })
    expect(opusPayload.temperature).toBeUndefined()

    const mockXaiFetch: FetchLike = async (url) => {
      expect(String(url)).toContain('api.x.ai/v1/chat/completions')
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"score": 71.5, "reason": "ok"}' } }],
          usage: { prompt_tokens: 500, completion_tokens: 20 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    const xaiRes = await invokeProvider({
      provider: 'xai',
      model: 'grok-4.7',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      apiKey: 'test-key',
      fetchFn: mockXaiFetch,
    })
    expect(parseScoreFromText(xaiRes.text)).toBe(71.5)
  })
})
