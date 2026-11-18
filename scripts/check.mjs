#!/usr/bin/env node
/**
 * Dependency-free pre-flight check for the published package and its market
 * index. Run locally and in CI before releasing.
 */
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const checks = []

function check(condition, message) {
  checks.push(message)
  if (!condition) failures.push(message)
}

const readJson = async (relative) => JSON.parse(await readFile(path.join(root, relative), 'utf8'))
const exists = async (relative) => {
  try {
    await stat(path.join(root, relative))
    return true
  } catch {
    return false
  }
}

const manifest = await readJson('package.json')
check(/^dsh-[a-z0-9-]+$/.test(manifest.name), `package name "${manifest.name}" looks like a dsh plugin`)
check(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version), `version ${manifest.version} is SemVer`)
check(manifest.private !== true, 'package.json does not set private')
check(manifest.license === 'MIT', 'license is MIT')
check(manifest.type === 'module', 'package is an ES module')
check(typeof manifest.repository?.url === 'string', 'repository.url is declared')
check(typeof manifest.homepage === 'string', 'homepage is declared')
check(manifest.engines?.node !== undefined, 'engines.node is declared')
check(manifest.engines?.dsh !== undefined, 'engines.dsh is declared')
check(manifest.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch points at cordis.patch.yml')
check(Array.isArray(manifest.dsh?.bundle?.platforms) && manifest.dsh.bundle.platforms.includes('darwin'), 'dsh.bundle.platforms declares darwin')
check(manifest.dsh?.client?.platform === 'web', 'dsh.client.platform is web')

for (const target of ['.', './client', './cordis.patch.yml', './icon', './package.json']) {
  const exported = manifest.exports?.[target]
  check(typeof exported === 'string' && (await exists(exported)), `exports["${target}"] resolves to an existing file`)
}

const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8')
check(patch.includes(`name: ${manifest.name}`), 'cordis.patch.yml inserts the package name')
check(patch.includes('insert:'), 'cordis.patch.yml is an insert patch')

const locales = ['locale/en.json', 'locale/zh.json']
for (const file of locales) {
  const locale = await readJson(file)
  const detail = locale.meta?.detail
  check(typeof locale.meta?.title === 'string' && locale.meta.title !== '', `${file} has meta.title`)
  check(typeof locale.meta?.description === 'string' && locale.meta.description !== '', `${file} has meta.description`)
  check(typeof detail === 'string' && detail.endsWith('.md') && !detail.startsWith('/') && !detail.split('/').includes('..'), `${file} meta.detail is a relative markdown path`)
  if (typeof detail === 'string') {
    check(await exists(detail), `${file} meta.detail target ${detail} exists`)
    const document = await readFile(path.join(root, detail), 'utf8')
    const images = [...document.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((match) => match[1])
    check(images.length > 0, `${detail} embeds at least one image`)
    for (const image of images) {
      check(!/^(?:https?:|data:)/.test(image), `${detail} image ${image} is relative`)
      check(await exists(path.join(path.dirname(detail), image)), `${detail} image ${image} exists`)
    }
  }
}

for (const file of ['README.md', 'README.zh.md', 'LICENSE', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'icon.svg']) {
  check(await exists(file), `${file} exists`)
}
const icon = await stat(path.join(root, 'icon.svg'))
check(icon.size <= 256 * 1024, `icon.svg is ${icon.size} bytes (<= 256 KiB)`)

const index = await readJson('market/index.json')
check(index.format === 1, 'market index uses format 1')
check(typeof index.title?.en === 'string', 'market index title.en is set')
check(Array.isArray(index.plugins) && index.plugins.length > 0, 'market index lists at least one plugin')
const plugin = index.plugins.find((entry) => entry.name === manifest.name)
check(plugin !== undefined, `market index lists ${manifest.name}`)
if (plugin !== undefined) {
  check(typeof plugin.title?.en === 'string', `${manifest.name} has a market title`)
  check(plugin.metadata?.category === 'ui', `${manifest.name} is categorized as ui`)
  check(index.metadata?.categories?.ui !== undefined, 'market index declares the ui category')
  check(plugin.versions.some((version) => version.version === manifest.version), `market index lists version ${manifest.version}`)
  for (const version of plugin.versions) {
    check(Number.isInteger(version.publishTimestamp) && version.publishTimestamp > 0, `version ${version.version} has a publish timestamp`)
    check(['npm', 'git'].includes(version.source?.type), `version ${version.version} has a valid source`)
    if (version.source?.type === 'git') {
      check(/^[0-9a-f]{40}$/.test(version.source.commit), `version ${version.version} pins a 40-hex commit`)
    }
    check(typeof version.engines?.dsh === 'string', `version ${version.version} declares engines.dsh`)
  }
}

if (failures.length > 0) {
  console.error(`check failed (${failures.length}/${checks.length}):`)
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exitCode = 1
} else {
  console.log(`check passed (${checks.length} checks)`)
}
