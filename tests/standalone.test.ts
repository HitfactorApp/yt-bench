import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const PKG_ROOT = resolve(import.meta.dir, '..')

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectTsFiles(full))
    else if (entry.endsWith('.ts')) out.push(full)
  }
  return out
}

describe('Standalone open-source isolation', () => {
  test('contains zero @mono/* imports and zero imports escaping tools/yt-bench', () => {
    const files = [
      ...collectTsFiles(join(PKG_ROOT, 'src')),
      ...collectTsFiles(join(PKG_ROOT, 'tests')),
    ]
    expect(files.length).toBeGreaterThan(0)

    const importRe = /(?:from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\))/g

    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      let match: RegExpExecArray | null
      while ((match = importRe.exec(content)) !== null) {
        const spec = match[1] ?? match[2] ?? ''
        expect(spec.startsWith('@mono/')).toBe(false)
        if (spec.startsWith('.')) {
          const target = resolve(join(file, '..'), spec)
          const rel = relative(PKG_ROOT, target)
          expect(rel.startsWith('..')).toBe(false)
        }
      }
    }
  })
})
