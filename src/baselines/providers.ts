import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { hashStringToSeed } from '../stats.ts'
import type { FetchLike } from '../fetch-thumbs.ts'

export type LlmProvider = 'anthropic' | 'openai' | 'openrouter' | 'google' | 'xai'

export interface ModelPricing {
  provider: LlmProvider
  model: string
  displayName?: string
  group?: 'frontier' | 'open_weight' | 'legacy'
  supportsVision?: boolean
  inputUsdPerMillion: number
  outputUsdPerMillion: number
}

export const MODEL_PRICING_CATALOG: Readonly<Record<string, ModelPricing>> = {
  // --- Current frontier proprietary models (2026-12) ---
  'claude-opus-5-5': {
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    displayName: 'Claude Opus 5.5',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 4.0,
    outputUsdPerMillion: 20.0,
  },
  'anthropic/claude-opus-5-5': {
    provider: 'openrouter',
    model: 'anthropic/claude-opus-5-5',
    displayName: 'Claude Opus 5.5',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 4.0,
    outputUsdPerMillion: 20.0,
  },
  'claude-fable-5-2': {
    provider: 'anthropic',
    model: 'claude-fable-5-2',
    displayName: 'Claude Fable 5.2',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 8.0,
    outputUsdPerMillion: 40.0,
  },
  'anthropic/claude-fable-5-2': {
    provider: 'openrouter',
    model: 'anthropic/claude-fable-5-2',
    displayName: 'Claude Fable 5.2',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 8.0,
    outputUsdPerMillion: 40.0,
  },
  'gpt-6.2-sol': {
    provider: 'openai',
    model: 'gpt-6.2-sol',
    displayName: 'GPT-6.2 Sol',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 2.0,
    outputUsdPerMillion: 10.0,
  },
  'openai/gpt-6.2-sol': {
    provider: 'openrouter',
    model: 'openai/gpt-6.2-sol',
    displayName: 'GPT-6.2 Sol',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 2.0,
    outputUsdPerMillion: 10.0,
  },
  'gpt-6-astra': {
    provider: 'openai',
    model: 'gpt-6-astra',
    displayName: 'GPT-6 Astra',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 10.0,
    outputUsdPerMillion: 50.0,
  },
  'openai/gpt-6-astra': {
    provider: 'openrouter',
    model: 'openai/gpt-6-astra',
    displayName: 'GPT-6 Astra',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 10.0,
    outputUsdPerMillion: 50.0,
  },
  'google/gemini-4-neon': {
    provider: 'openrouter',
    model: 'google/gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 3.0,
    outputUsdPerMillion: 15.0,
  },
  'gemini-4-neon': {
    provider: 'google',
    model: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 3.0,
    outputUsdPerMillion: 15.0,
  },
  'google/gemini-4-hydrogen': {
    provider: 'openrouter',
    model: 'google/gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 1.5,
    outputUsdPerMillion: 7.5,
  },
  'grok-4.7': {
    provider: 'xai',
    model: 'grok-4.7',
    displayName: 'Grok 4.7',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 2.0,
    outputUsdPerMillion: 6.0,
  },
  'x-ai/grok-4.7': {
    provider: 'openrouter',
    model: 'x-ai/grok-4.7',
    displayName: 'Grok 4.7',
    group: 'frontier',
    supportsVision: true,
    inputUsdPerMillion: 2.0,
    outputUsdPerMillion: 6.0,
  },

  // --- Open-weight / open-source models (via OpenRouter) ---
  'qwen/qwen3.8-max-0902': {
    provider: 'openrouter',
    model: 'qwen/qwen3.8-max-0902',
    displayName: 'Qwen 3.8 Max',
    group: 'open_weight',
    supportsVision: true,
    inputUsdPerMillion: 2.0,
    outputUsdPerMillion: 6.0,
  },
  'qwen/qwen3-vl-30b-a3b-instruct': {
    provider: 'openrouter',
    model: 'qwen/qwen3-vl-30b-a3b-instruct',
    displayName: 'Qwen3-VL 30B-A3B',
    group: 'open_weight',
    supportsVision: true,
    inputUsdPerMillion: 0.15,
    outputUsdPerMillion: 0.6,
  },
  'qwen/qwen3.5-9b': {
    provider: 'openrouter',
    model: 'qwen/qwen3.5-9b',
    displayName: 'Qwen 3.5 9B',
    group: 'open_weight',
    supportsVision: true,
    inputUsdPerMillion: 0.17,
    outputUsdPerMillion: 0.25,
  },
  'deepseek/deepseek-v4-flash': {
    provider: 'openrouter',
    model: 'deepseek/deepseek-v4-flash',
    displayName: 'DeepSeek V4 Flash',
    group: 'open_weight',
    supportsVision: false,
    inputUsdPerMillion: 0.09,
    outputUsdPerMillion: 0.18,
  },
  'moonshotai/kimi-k3': {
    provider: 'openrouter',
    model: 'moonshotai/kimi-k3',
    displayName: 'Kimi K3',
    group: 'open_weight',
    supportsVision: true,
    inputUsdPerMillion: 0.239,
    outputUsdPerMillion: 11.936,
  },
  'moonshotai/kimi-k2.5': {
    provider: 'openrouter',
    model: 'moonshotai/kimi-k2.5',
    displayName: 'Kimi K2.5',
    group: 'open_weight',
    supportsVision: true,
    inputUsdPerMillion: 0.5,
    outputUsdPerMillion: 2.5,
  },
  'meta/muse-spark-1.3-contributor': {
    provider: 'openrouter',
    model: 'meta/muse-spark-1.3-contributor',
    displayName: 'Meta Muse Spark 1.3',
    group: 'open_weight',
    supportsVision: true,
    inputUsdPerMillion: 0.1,
    outputUsdPerMillion: 0.2,
  },
  'z-ai/glm-5.3-flash': {
    provider: 'openrouter',
    model: 'z-ai/glm-5.3-flash',
    displayName: 'GLM 5.3 Flash',
    group: 'open_weight',
    supportsVision: true,
    inputUsdPerMillion: 0.0399,
    outputUsdPerMillion: 0.0784,
  },

  // --- Legacy catalog entries kept for backwards compatibility ---
  'claude-opus-4-8': {
    provider: 'anthropic',
    model: 'claude-opus-4-8',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 5.0,
    outputUsdPerMillion: 25.0,
  },
  'claude-opus-4-6': {
    provider: 'anthropic',
    model: 'claude-opus-4-6',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 5.0,
    outputUsdPerMillion: 25.0,
  },
  'claude-sonnet-4-6': {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 3.0,
    outputUsdPerMillion: 15.0,
  },
  'gpt-5.5': {
    provider: 'openai',
    model: 'gpt-5.5',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 5.0,
    outputUsdPerMillion: 30.0,
  },
  'openai/gpt-5.5': {
    provider: 'openrouter',
    model: 'openai/gpt-5.5',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 5.0,
    outputUsdPerMillion: 30.0,
  },
  'gpt-4o': {
    provider: 'openai',
    model: 'gpt-4o',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 2.5,
    outputUsdPerMillion: 10.0,
  },
  'gemini-2.5-pro': {
    provider: 'google',
    model: 'gemini-2.5-pro',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 1.25,
    outputUsdPerMillion: 10.0,
  },
  'gemini-2.5-flash': {
    provider: 'google',
    model: 'gemini-2.5-flash',
    group: 'legacy',
    supportsVision: true,
    inputUsdPerMillion: 0.3,
    outputUsdPerMillion: 2.5,
  },
}

export const DEFAULT_BENCHMARK_SLATE: readonly string[] = [
  'claude-opus-5-5',
  'claude-fable-5-2',
  'openai/gpt-6.2-sol',
  'openai/gpt-6-astra',
  'google/gemini-4-neon',
  'x-ai/grok-4.7',
  'qwen/qwen3.8-max-0902',
  'qwen/qwen3-vl-30b-a3b-instruct',
  'moonshotai/kimi-k3',
  'meta/muse-spark-1.3-contributor',
  'z-ai/glm-5.3-flash',
]

export interface ImageAttachment {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp'
  base64: string
}

export type ReasoningEffort = 'low' | 'medium' | 'high'

export interface ProviderRequest {
  provider: LlmProvider
  model: string
  systemPrompt: string
  userPrompt: string
  images?: ImageAttachment[]
  maxTokens?: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
  apiKey?: string
  baseUrl?: string
  dryRun?: boolean
  dryRunSeedKey?: string
  fetchFn?: FetchLike
}

export interface ProviderResponse {
  text: string
  inputTokens: number
  outputTokens: number
  reasoningTokens?: number
  costUsd: number
  latencyMs: number
  dryRun: boolean
}

export function estimateTokens(text: string, imageCount = 0): number {
  const textTokens = Math.max(1, Math.ceil(text.length / 4))
  // Standard vision image token budget approximation (~768 tokens per thumbnail).
  return textTokens + imageCount * 768
}

export function estimateCostUsd(
  provider: LlmProvider,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const known = MODEL_PRICING_CATALOG[model]
  const inputRate =
    known?.inputUsdPerMillion ??
    (provider === 'anthropic' ? 5.0 : provider === 'google' ? 1.25 : 5.0)
  const outputRate =
    known?.outputUsdPerMillion ??
    (provider === 'anthropic' ? 25.0 : provider === 'google' ? 10.0 : 30.0)
  return (inputTokens / 1_000_000) * inputRate + (outputTokens / 1_000_000) * outputRate
}

const ANTHROPIC_ALWAYS_THINKING_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5'])
const OPENROUTER_MAX_TOKENS_REASONING_MODELS = new Set(['qwen/qwen3.8-max-0902'])
const NON_REASONING_MODELS = new Set(['qwen/qwen3-vl-30b-a3b-instruct', 'qwen/qwen3.5-9b', 'gpt-4o'])

function thinkingRoomForEffort(effort: ReasoningEffort): number {
  return effort === 'high' ? 4000 : effort === 'medium' ? 2500 : 1500
}

export function buildAnthropicPayload(req: ProviderRequest): Record<string, unknown> {
  const content: Array<Record<string, unknown>> = []
  for (const img of req.images ?? []) {
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: img.mediaType,
        data: img.base64,
      },
    })
  }
  content.push({ type: 'text', text: req.userPrompt })

  const baseMaxTokens = req.maxTokens ?? 256
  const alwaysThinks = ANTHROPIC_ALWAYS_THINKING_MODELS.has(req.model)
  const useThinking = alwaysThinks || req.reasoningEffort !== undefined
  const effort: ReasoningEffort = req.reasoningEffort ?? 'low'
  const maxTokens = useThinking ? baseMaxTokens + thinkingRoomForEffort(effort) : baseMaxTokens

  return {
    model: req.model,
    max_tokens: maxTokens,
    system: req.systemPrompt,
    messages: [{ role: 'user', content }],
    ...(useThinking
      ? {
          thinking: { type: 'adaptive' },
          output_config: { effort },
        }
      : req.temperature !== undefined
        ? { temperature: req.temperature }
        : {}),
  }
}

export function buildOpenAiPayload(req: ProviderRequest): Record<string, unknown> {
  const userContent: Array<Record<string, unknown>> = [
    { type: 'text', text: req.userPrompt },
  ]
  for (const img of req.images ?? []) {
    userContent.push({
      type: 'image_url',
      image_url: {
        url: `data:${img.mediaType};base64,${img.base64}`,
      },
    })
  }

  const baseMaxTokens = req.maxTokens ?? 256
  const applyReasoning =
    req.reasoningEffort !== undefined && !NON_REASONING_MODELS.has(req.model)
  const maxTokens = applyReasoning
    ? baseMaxTokens + thinkingRoomForEffort(req.reasoningEffort!)
    : baseMaxTokens

  const extra: Record<string, unknown> = {}
  if (applyReasoning) {
    if (req.provider === 'openrouter') {
      if (OPENROUTER_MAX_TOKENS_REASONING_MODELS.has(req.model)) {
        extra.reasoning = { max_tokens: req.reasoningEffort === 'high' ? 4096 : req.reasoningEffort === 'medium' ? 2048 : 1024 }
      } else {
        extra.reasoning = { effort: req.reasoningEffort }
      }
      if (req.model === 'meta/muse-spark-1.3-contributor') {
        extra.provider = { only: ['meta'], allow_fallbacks: false, require_parameters: true, data_collection: 'allow' }
      } else if (req.model === 'qwen/qwen3.8-max-0902') {
        extra.provider = { only: ['alibaba'], allow_fallbacks: false, require_parameters: true, data_collection: 'deny' }
      }
    } else if (req.provider === 'openai') {
      extra.reasoning_effort = req.reasoningEffort
    }
  }

  return {
    model: req.model,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: req.systemPrompt },
      { role: 'user', content: userContent },
    ],
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...extra,
  }
}

export function buildGooglePayload(req: ProviderRequest): Record<string, unknown> {
  const parts: Array<Record<string, unknown>> = [{ text: req.userPrompt }]
  for (const img of req.images ?? []) {
    parts.push({
      inlineData: {
        mimeType: img.mediaType,
        data: img.base64,
      },
    })
  }

  return {
    systemInstruction: { parts: [{ text: req.systemPrompt }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      maxOutputTokens: req.maxTokens ?? 256,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    },
  }
}

function resolveApiKey(provider: LlmProvider, explicit?: string): string {
  if (explicit) return explicit
  if (provider === 'anthropic') {
    const key = process.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY_OPEX
    if (key) return key
    throw new Error('ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY_OPEX) is not set.')
  }
  if (provider === 'openai') {
    const key = process.env.OPENAI_API_KEY ?? process.env.OPENAI_API_KEY_OPEX
    if (key) return key
    throw new Error('OPENAI_API_KEY (or OPENAI_API_KEY_OPEX) is not set.')
  }
  if (provider === 'xai') {
    const key = process.env.XAI_API_KEY ?? process.env.XAI_API_KEY_OPEX
    if (key) return key
    throw new Error('XAI_API_KEY (or XAI_API_KEY_OPEX) is not set.')
  }
  if (provider === 'openrouter') {
    const key = process.env.OPENROUTER_API_KEY ?? process.env.OPENROUTER_API_KEY_OPEX
    if (key) return key
    throw new Error('OPENROUTER_API_KEY (or OPENROUTER_API_KEY_OPEX) is not set.')
  }
  const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY
  if (key) return key
  throw new Error('GEMINI_API_KEY or GOOGLE_API_KEY is not set.')
}

async function fetchWithRetry(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  maxRetries = 3,
): Promise<Response> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchFn(url, init)
      if (res.ok || ![408, 429, 500, 502, 503, 504].includes(res.status) || attempt === maxRetries) {
        return res
      }
      await res.text().catch(() => '')
    } catch (err) {
      lastErr = err
      if (attempt === maxRetries) throw err
    }
    const backoffMs = Math.min(8000, 750 * 2 ** attempt + Math.floor(Math.random() * 250))
    await new Promise((r) => setTimeout(r, backoffMs))
  }
  throw lastErr instanceof Error ? lastErr : new Error('Request failed after retries')
}

function extractOpenAiContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'object' && part !== null && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
      .join('\n')
  }
  return ''
}

export async function invokeProvider(req: ProviderRequest): Promise<ProviderResponse> {
  if (req.dryRun) {
    const inputTokens = estimateTokens(
      `${req.systemPrompt}\n${req.userPrompt}`,
      req.images?.length ?? 0,
    )
    const outputTokens = 28
    const seed = hashStringToSeed(
      `${req.provider}:${req.model}:${req.dryRunSeedKey ?? req.userPrompt}`,
    )
    const score = Number((((seed % 900) / 10) + 5).toFixed(1)) // 5.0 - 94.9
    const winner = seed % 5 === 0 ? 'tie' : seed % 2 === 0 ? 'a' : 'b'
    const isAb = req.userPrompt.includes('Variant A') && req.userPrompt.includes('Variant B')
    const text = isAb
      ? JSON.stringify({ winner, confidence: 0.62, reason: 'dry-run' })
      : JSON.stringify({ score, reason: 'dry-run' })

    return {
      text,
      inputTokens,
      outputTokens,
      costUsd: estimateCostUsd(req.provider, req.model, inputTokens, outputTokens),
      latencyMs: 1,
      dryRun: true,
    }
  }

  const fetchFn: FetchLike = req.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const apiKey = resolveApiKey(req.provider, req.apiKey)
  const start = performance.now()

  if (req.provider === 'anthropic') {
    const url = req.baseUrl ?? 'https://api.anthropic.com/v1/messages'
    const res = await fetchWithRetry(fetchFn, url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(buildAnthropicPayload(req)),
    })
    if (!res.ok) {
      throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`)
    }
    const json = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>
      usage?: { input_tokens?: number; output_tokens?: number }
    }
    const text = (json.content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text!)
      .join('\n')
    const inputTokens =
      json.usage?.input_tokens ??
      estimateTokens(`${req.systemPrompt}\n${req.userPrompt}`, req.images?.length ?? 0)
    const outputTokens = json.usage?.output_tokens ?? estimateTokens(text)
    return {
      text,
      inputTokens,
      outputTokens,
      costUsd: estimateCostUsd(req.provider, req.model, inputTokens, outputTokens),
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      dryRun: false,
    }
  }

  if (req.provider === 'openai' || req.provider === 'openrouter' || req.provider === 'xai') {
    const url =
      req.baseUrl ??
      (req.provider === 'openrouter'
        ? 'https://openrouter.ai/api/v1/chat/completions'
        : req.provider === 'xai'
          ? 'https://api.x.ai/v1/chat/completions'
          : 'https://api.openai.com/v1/chat/completions')
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    }
    if (req.provider === 'openrouter') {
      headers['http-referer'] = 'https://github.com/HitfactorApp/yt-bench'
      headers['x-title'] = 'yt-bench'
    }
    const res = await fetchWithRetry(fetchFn, url, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildOpenAiPayload(req)),
    })
    if (!res.ok) {
      throw new Error(`${req.provider} API error ${res.status}: ${await res.text()}`)
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>
      usage?: {
        prompt_tokens?: number
        completion_tokens?: number
        cost?: number
        completion_tokens_details?: { reasoning_tokens?: number }
      }
    }
    const text = extractOpenAiContent(json.choices?.[0]?.message?.content)
    const inputTokens =
      json.usage?.prompt_tokens ??
      estimateTokens(`${req.systemPrompt}\n${req.userPrompt}`, req.images?.length ?? 0)
    const outputTokens = json.usage?.completion_tokens ?? estimateTokens(text)
    const reasoningTokens = json.usage?.completion_tokens_details?.reasoning_tokens
    const billedOutputTokens =
      req.provider === 'xai' && typeof reasoningTokens === 'number'
        ? outputTokens + reasoningTokens
        : outputTokens
    const reportedCost =
      typeof json.usage?.cost === 'number' && Number.isFinite(json.usage.cost)
        ? json.usage.cost
        : estimateCostUsd(req.provider, req.model, inputTokens, billedOutputTokens)
    return {
      text,
      inputTokens,
      outputTokens,
      reasoningTokens,
      costUsd: reportedCost,
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      dryRun: false,
    }
  }

  // Google Gemini Generative Language API
  const url =
    req.baseUrl ??
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent?key=${encodeURIComponent(apiKey)}`
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildGooglePayload(req)),
  })
  if (!res.ok) {
    throw new Error(`Google Gemini API error ${res.status}: ${await res.text()}`)
  }
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
  }
  const text = (json.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('\n')
  const inputTokens =
    json.usageMetadata?.promptTokenCount ??
    estimateTokens(`${req.systemPrompt}\n${req.userPrompt}`, req.images?.length ?? 0)
  const outputTokens = json.usageMetadata?.candidatesTokenCount ?? estimateTokens(text)
  return {
    text,
    inputTokens,
    outputTokens,
    costUsd: estimateCostUsd(req.provider, req.model, inputTokens, outputTokens),
    latencyMs: Math.max(1, Math.round(performance.now() - start)),
    dryRun: false,
  }
}

export function parseScoreFromText(text: string): number {
  const jsonMatch = text.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
      if (typeof parsed.score === 'number' && Number.isFinite(parsed.score)) {
        return parsed.score
      }
      if (typeof parsed.rating === 'number' && Number.isFinite(parsed.rating)) {
        return parsed.rating
      }
    } catch {
      // Fall back to regex number extraction.
    }
  }
  const numMatch = text.match(/(?:score|rating)\s*[:=]\s*(-?\d+(?:\.\d+)?)/i)
  if (numMatch) {
    const v = Number.parseFloat(numMatch[1]!)
    if (Number.isFinite(v)) return v
  }
  const bare = text.match(/\b(\d+(?:\.\d+)?)\b/)
  if (bare) {
    const v = Number.parseFloat(bare[1]!)
    if (Number.isFinite(v)) return v
  }
  throw new Error(`Could not extract numeric score from response: ${text.slice(0, 120)}`)
}

export function parseAbChoiceFromText(text: string): {
  winner: 'a' | 'b' | 'tie'
  confidence: number | null
} {
  const jsonMatch = text.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
      const rawWinner = String(parsed.winner ?? parsed.predicted_arm ?? '').toLowerCase()
      const conf =
        typeof parsed.confidence === 'number' &&
        Number.isFinite(parsed.confidence) &&
        parsed.confidence >= 0 &&
        parsed.confidence <= 1
          ? parsed.confidence
          : null
      if (rawWinner === 'a' || rawWinner === 'b' || rawWinner === 'tie') {
        return { winner: rawWinner, confidence: conf }
      }
    } catch {
      // Fall back to regex extraction.
    }
  }
  const match = text.match(/\b(?:winner|variant)\s*[:=]?\s*(a|b|tie)\b/i)
  if (match) {
    return {
      winner: match[1]!.toLowerCase() as 'a' | 'b' | 'tie',
      confidence: null,
    }
  }
  throw new Error(`Could not extract A/B winner from response: ${text.slice(0, 120)}`)
}

// --- Append-only JSONL Cache ---

export interface CacheEntry<T> {
  key: string
  value: T
  cached_at: string
}

export class AppendOnlyJsonlCache<T> {
  private readonly filePath: string | null
  private readonly map = new Map<string, T>()

  constructor(filePath?: string) {
    this.filePath = filePath ?? null
    if (this.filePath && existsSync(this.filePath)) {
      const raw = readFileSync(this.filePath, 'utf8')
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const entry = JSON.parse(trimmed) as CacheEntry<T>
          if (typeof entry.key === 'string' && entry.value !== undefined) {
            this.map.set(entry.key, entry.value)
          }
        } catch {
          // Ignore trailing partial line if a previous run was interrupted.
        }
      }
    }
  }

  get(key: string): T | undefined {
    return this.map.get(key)
  }

  has(key: string): boolean {
    return this.map.has(key)
  }

  get size(): number {
    return this.map.size
  }

  set(key: string, value: T): void {
    this.map.set(key, value)
    if (this.filePath) {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const entry: CacheEntry<T> = {
        key,
        value,
        cached_at: new Date().toISOString(),
      }
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8')
    }
  }
}

export function loadLocalImageAttachment(filePath: string): ImageAttachment | null {
  if (!existsSync(filePath)) return null
  const lower = filePath.toLowerCase()
  const mediaType: ImageAttachment['mediaType'] = lower.endsWith('.png')
    ? 'image/png'
    : lower.endsWith('.webp')
      ? 'image/webp'
      : 'image/jpeg'
  const base64 = readFileSync(filePath).toString('base64')
  return { mediaType, base64 }
}
