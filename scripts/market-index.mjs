#!/usr/bin/env node
/**
 * Regenerate `market/index.json` — a format-1 DSH plugin market index that lists
 * this package, so users can add one URL in Discover and install from it.
 *
 * Usage:
 *   node scripts/market-index.mjs
 *   MARKET_PUBLISH_TIMESTAMP=1789000000 node scripts/market-index.mjs
 *
 * The script keeps earlier version entries, replaces the entry for the current
 * package version, and sorts versions by descending SemVer precedence.
 *
 * By default every version installs from a pinned Git commit of this repository,
 * so the index works without publishing to npm:
 *   git add -A && git commit -m "..." && git push
 *   node scripts/market-index.mjs            # pins the pushed HEAD
 *   git add market/index.json && git commit -m "chore: market index" && git push
 *
 * Set MARKET_COMMIT=<sha> to pin another commit, and pass --npm to emit npm
 * sources instead once the package is published to a registry.
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readJson = async (relative) => JSON.parse(await readFile(path.join(root, relative), 'utf8'))
const manifest = await readJson('package.json')
const localeEn = await readJson('locale/en.json')
const localeZh = await readJson('locale/zh.json')

const indexPath = path.join(root, 'market/index.json')
const previous = existsSync(indexPath) ? JSON.parse(await readFile(indexPath, 'utf8')) : { plugins: [] }
const previousPlugin = previous.plugins?.find((plugin) => plugin.name === manifest.name)
const previousVersion = previousPlugin?.versions?.find((version) => version.version === manifest.version)

// Reuse the recorded publish time so re-running for the same version is a no-op.
const timestamp = Number(
  process.env.MARKET_PUBLISH_TIMESTAMP ?? previousVersion?.publishTimestamp ?? Math.floor(Date.now() / 1000),
)
if (!Number.isInteger(timestamp) || timestamp <= 0) {
  throw new Error(`MARKET_PUBLISH_TIMESTAMP must be a positive integer, got ${String(process.env.MARKET_PUBLISH_TIMESTAMP)}`)
}

/** Descending SemVer precedence, pre-release before its release. */
function compareVersions(left, right) {
  const parse = (value) => {
    const [core, pre = ''] = value.split('-', 2)
    const numbers = core.split('.').map(Number)
    return { numbers, pre: pre === '' ? [] : pre.split('.') }
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) return b.numbers[index] - a.numbers[index]
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return -1
  if (b.pre.length === 0) return 1
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const partA = a.pre[index]
    const partB = b.pre[index]
    if (partA === undefined) return 1
    if (partB === undefined) return -1
    const numericA = /^\d+$/.test(partA)
    const numericB = /^\d+$/.test(partB)
    if (numericA && numericB && Number(partA) !== Number(partB)) return Number(partB) - Number(partA)
    if (numericA !== numericB) return numericA ? -1 : 1
    if (partA !== partB) return partA < partB ? 1 : -1
  }
  return 0
}

const repositoryUrl = manifest.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')
const useNpm = process.argv.includes('--npm')
const git = (args) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' }).trim()
// A commit that only re-pins this index must not become the pin itself, or every
// regeneration would chase its own tail with a new commit.
const headSubject = git('log -1 --format=%s')
const pinCommit = /^chore: market index/i.test(headSubject) ? git('rev-parse HEAD^') : git('rev-parse HEAD')
const commit = process.env.MARKET_COMMIT ?? pinCommit
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`MARKET_COMMIT must be a full 40-hex commit, got ${commit}`)

const current = {
  version: manifest.version,
  publishTimestamp: timestamp,
  source: useNpm ? { type: 'npm' } : { type: 'git', url: repositoryUrl, commit },
  engines: manifest.engines?.dsh === undefined ? {} : { dsh: manifest.engines.dsh },
}

const versions = [
  current,
  ...(previousPlugin?.versions ?? []).filter((version) => version.version !== current.version),
].sort((left, right) => compareVersions(left.version, right.version))

const index = {
  format: 1,
  title: { en: 'DSH Screenshot', zh: '对话框截图' },
  description: {
    en: 'A macOS region-capture plugin for the DeepSeek Harness composer.',
    zh: '面向 DeepSeek Harness 对话框的 macOS 框选截图插件。',
  },
  metadata: {
    categories: { ui: { title: { en: 'Interface', zh: '界面' } } },
    labels: {},
    sortKeys: {},
  },
  plugins: [
    {
      name: manifest.name,
      title: { en: localeEn.meta.title, zh: localeZh.meta.title },
      description: { en: localeEn.meta.description, zh: localeZh.meta.description },
      // Absolute, so the index works from raw.githubusercontent.com without copying icon.svg beside it.
      icon: `${repositoryUrl.replace('github.com', 'raw.githubusercontent.com')}/main/icon.svg`,
      author: manifest.author?.name ?? 'zhaoyanbo1',
      homepage: manifest.homepage,
      repository: { url: manifest.repository.url.replace(/^git\+/, '').replace(/\.git$/, '') },
      metadata: {
        category: 'ui',
        keywords: manifest.keywords ?? [],
        labels: [],
        sortKeys: {},
      },
      versions,
    },
  ],
}

await mkdir(path.dirname(indexPath), { recursive: true })
await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
console.log(`wrote market/index.json (${manifest.name}@${manifest.version}, ${versions.length} version(s))`)

// Validate with DSH's own parser when it is reachable (normally via DSH_INSTALL_DIR).
try {
  const { parseMarketIndex } = await import('@deepseek-ai/dsh-plugin-market-index')
  parseMarketIndex(index, process.env.MARKET_INDEX_URL ?? 'https://raw.githubusercontent.com/zhaoyanbo1/dsh-screenshot-macos/main/market/index.json')
  console.log('validated with @deepseek-ai/dsh-plugin-market-index')
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
  console.log('skipped parser validation (install @deepseek-ai/dsh-plugin-market-index to enable it)')
}
