#!/usr/bin/env bun
import { runCommitCli } from './commit.ts'
import { runFetchThumbsCli } from './fetch-thumbs.ts'
import { runScoreCli } from './score.ts'
import { runContextRichCli } from './baselines/context-rich.ts'
import { runZeroShotCli } from './baselines/zero-shot.ts'

export async function runCli(argv: readonly string[]): Promise<number> {
  const cmd = argv[0]
  const rest = argv.slice(1)

  if (cmd === 'score') {
    return runScoreCli(rest)
  }
  if (cmd === 'commit') {
    return runCommitCli(rest)
  }
  if (cmd === 'fetch-thumbs') {
    return runFetchThumbsCli(rest)
  }
  if (cmd === 'baseline') {
    const mode = rest[0]
    if (mode === 'zero-shot') return runZeroShotCli(rest.slice(1))
    if (mode === 'context-rich') return runContextRichCli(rest.slice(1))
    console.error('Usage: yt-bench baseline <zero-shot|context-rich> [options]')
    return 1
  }

  console.error(
    [
      'yt-bench v1.0 — Public YouTube Prediction Benchmark CLI',
      '',
      'Commands:',
      '  yt-bench score --manifest <path> --outcomes <path> --predictions <path|dir> [--horizon d7|d30|ab] [--out <dir|file.json>]',
      '  yt-bench commit <create|verify> --predictions <path> --manifest <path> [options]',
      '  yt-bench fetch-thumbs --manifest <path> [--out-dir <dir>] [--verify-only]',
      '  yt-bench baseline <zero-shot|context-rich> --manifest <path> [--provider anthropic|openai|openrouter|google|xai] [--model <id>] [--dry-run]',
    ].join('\n'),
  )
  return cmd === '--help' || cmd === '-h' ? 0 : 1
}

if (import.meta.main) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code))
}
