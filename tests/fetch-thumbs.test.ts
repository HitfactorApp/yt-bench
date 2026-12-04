import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fetchAndVerifyThumbnails,
  thumbnailFilePath,
  type FetchLike,
  type ThumbnailTarget,
} from '../src/fetch-thumbs.ts'
import { sha256Hex } from '../src/schema.ts'

describe('fetchAndVerifyThumbnails', () => {
  test('downloads, verifies SHA-256, uses local cache on re-run, and rejects mismatches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yt-bench-thumbs-'))
    try {
      const bytesOk = new TextEncoder().encode('fake-jpeg-bytes-ok')
      const bytesBad = new TextEncoder().encode('tampered-bytes')
      const targets: ThumbnailTarget[] = [
        {
          key: 'vidOk123456',
          url: 'https://i.ytimg.com/vi/vidOk123456/hqdefault.jpg',
          expectedSha256: sha256Hex(bytesOk),
        },
        {
          key: 'vidBad12345',
          url: 'https://i.ytimg.com/vi/vidBad12345/hqdefault.jpg',
          expectedSha256: sha256Hex('expected-different-image'),
        },
        {
          key: 'vidErr12345',
          url: 'https://i.ytimg.com/vi/vidErr12345/hqdefault.jpg',
          expectedSha256: sha256Hex('unused'),
        },
      ]

      let fetchCalls = 0
      const mockFetch: FetchLike = async (input) => {
        fetchCalls++
        const url = String(input)
        if (url.includes('vidOk123456')) return new Response(bytesOk, { status: 200 })
        if (url.includes('vidBad12345')) return new Response(bytesBad, { status: 200 })
        return new Response('Not Found', { status: 404, statusText: 'Not Found' })
      }

      const first = await fetchAndVerifyThumbnails({
        targets,
        outDir: dir,
        fetchFn: mockFetch,
      })

      expect(fetchCalls).toBe(3)
      expect(first.downloaded).toBe(1)
      expect(first.verified).toBe(1)
      expect(first.mismatched).toBe(1)
      expect(first.failed).toBe(1)
      expect(existsSync(thumbnailFilePath(dir, targets[0]!))).toBe(true)
      expect(existsSync(thumbnailFilePath(dir, targets[1]!))).toBe(false)

      // Second run for the valid target hits local cache with 0 network calls
      fetchCalls = 0
      const second = await fetchAndVerifyThumbnails({
        targets: [targets[0]!],
        outDir: dir,
        fetchFn: mockFetch,
      })
      expect(fetchCalls).toBe(0)
      expect(second.cached).toBe(1)
      expect(second.verified).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
