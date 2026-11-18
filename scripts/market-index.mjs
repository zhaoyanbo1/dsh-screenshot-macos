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
 * package version, and sorts versions by descending SemVer precedence. Publish
 * this file (the `pages` workflow publishes it together with icon.svg) before
 * announcing a release.
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readJson = async (relative) => JSON.parse(await readFile(path.join(root, relative), 'utf8'))
const manifest = await readJson('package.json')
const localeEn = await readJson('locale/en.json')
const localeZh = await readJson('locale/zh.json')

const timestamp = Number(process.env.MARKET_PUBLISH_TIMESTAMP ?? Math.floor(Date.now() / 1000))
if (!Number.isInteger(timestamp) || timestamp <= 0) {
  throw new Error(`MARKET_PUBLISH_TIMESTAMP must be a positive integer, got ${String(process.env.MARKET_PUBLISH_TIMESTAMP)}`)
}

const indexPath = path.join(root, 'market/index.json')
const previous = existsSync(indexPath) ? JSON.parse(await readFile(indexPath, 'utf8')) : { plugins: [] }
const previousPlugin = previous.plugins?.find((plugin) => plugin.name === manifest.name)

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

const current = {
  version: manifest.version,
  publishTimestamp: timestamp,
  source: { type: 'npm' },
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
      // Relative to this index once published: the pages workflow copies icon.svg next to it.
      icon: './icon.svg',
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
  parseMarketIndex(index, 'https://zhaoyanbo1.github.io/dsh-screenshot-macos/index.json')
  console.log('validated with @deepseek-ai/dsh-plugin-market-index')
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
  console.log('skipped parser validation (install @deepseek-ai/dsh-plugin-market-index to enable it)')
}
