// Installs LightCraft's official web release into public/editor/.
//
//   pnpm update:lightcraft            the latest stable release
//   pnpm update:lightcraft 0.24.0     that release (or v0.24.0)
//   pnpm update:lightcraft --dry-run  say what would be installed, change nothing
//   pnpm verify:lightcraft            check public/editor/ against lightcraft.lock.json
//   node scripts/lightcraft.mjs ensure   install the pinned release if it is not there (dev, build)
//
// The editor is upstream's own build, byte for byte: a Rust program compiled to WebAssembly by the
// ArtCraft team (github.com/storytold/lightcraft). Nothing here builds or changes it. This script
// only fetches the archive, proves it is the one upstream published, and unpacks it.
//
// lightcraft.lock.json is the pin: the version, the archive's SHA-256 and the SHA-256 of every
// file of it that is installed. It is committed; public/editor/ is not (40 MB of binaries per
// release). `ensure` rebuilds the folder from the pin on a fresh clone, and refuses an archive
// that differs from it.
//
// One file is stored differently from how it is published. The editor's WebAssembly is 61 MiB,
// and Cloudflare stores no file over 25 MiB, so it is written as parts: gzipped once, the gzip
// stream cut every 20 MiB, under public/editor/_split/ with a manifest that lists them. The
// Worker puts them back in order when the page asks for the file (server/worker.ts). The pin
// still names the original file and its SHA-256, and `verify` puts the parts together to check it.
//
// Not installed: upstream's sample server configuration (`_headers`, `.htaccess`) and the
// compressed copy it ships of every file (`*.gz`, `*.br`), which Cloudflare would never serve.
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_ASSET_BYTES, MAX_ASSET_FILES, SPLIT_DIR, SPLIT_MANIFEST, UPSTREAM_REPO, assetName, assetUrl, checksumFor,
  firstVisitBytes, formatBytes, isPrecompressedCopy, joinParts, needsSplit, nonRelativeUrls, normalizeVersion, readZip,
  releaseTag, sha256, sitePath, splitFile, splitProblem
} from './lib/release.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const EDITOR_DIR = join(ROOT, 'public', 'editor')
const STAGING_DIR = join(ROOT, 'public', '.editor-staging')
const LOCK_FILE = join(ROOT, 'lightcraft.lock.json')
const USER_AGENT = 'lightcraft-web-updater'

const log = message => console.log(`lightcraft: ${message}`)

async function get(url, accept) {
  const headers = { 'user-agent': USER_AGENT, ...(accept ? { accept } : {}) }
  // Optional: lifts GitHub's limit of 60 anonymous API requests an hour. Sent to its API only.
  if (process.env.GITHUB_TOKEN && url.startsWith('https://api.github.com/')) {
    headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const response = await fetch(url, { headers, redirect: 'follow' })
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`)
  return response
}

async function download(url) {
  return Buffer.from(await (await get(url)).arrayBuffer())
}

async function readLock() {
  try {
    return JSON.parse(await readFile(LOCK_FILE, 'utf8'))
  }
  catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

/** The release to install: the newest stable one, or the one asked for. Never a nightly. */
async function findRelease(wanted) {
  const path = wanted ? `tags/${releaseTag(normalizeVersion(wanted))}` : 'latest'
  const release = await (await get(`https://api.github.com/repos/${UPSTREAM_REPO}/releases/${path}`, 'application/vnd.github+json')).json()
  if (release.draft || release.prerelease) throw new Error(`${release.tag_name} is not a stable release`)

  const version = normalizeVersion(release.tag_name)
  const asset = release.assets.find(a => a.name === assetName(version))
  if (!asset) throw new Error(`${release.tag_name} has no ${assetName(version)}: that release shipped no web build`)
  const sums = release.assets.find(a => a.name === 'SHA256SUMS.txt')
  return { version, release, asset, sums }
}

/**
 * The SHA-256 upstream published for the archive. SHA256SUMS.txt is the release's own list;
 * GitHub also records a digest of every uploaded file. Both are read when both exist, and they
 * must agree.
 */
async function publishedChecksum({ asset, sums }) {
  const fromApi = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]?.toLowerCase() ?? null
  const fromSums = sums ? checksumFor(await (await get(sums.browser_download_url)).text(), asset.name) : null
  if (fromApi && fromSums && fromApi !== fromSums) {
    throw new Error(`SHA256SUMS.txt and GitHub disagree about ${asset.name}: ${fromSums} and ${fromApi}`)
  }
  if (fromSums) return { checksum: fromSums, source: 'SHA256SUMS.txt' }
  if (fromApi) return { checksum: fromApi, source: 'GitHub release asset digest' }
  return null
}

/** Unpacks the archive in memory: `{ path: bytes }` for every file that is installed. */
function unpack(zip, version) {
  const files = {}
  const root = assetName(version).replace(/\.zip$/, '')
  const entries = readZip(zip).map(entry => ({ entry, path: sitePath(entry.name, root) })).filter(({ path }) => path)
  const paths = new Set(entries.map(({ path }) => path))
  for (const { entry, path } of entries) {
    if (!isPrecompressedCopy(path, original => paths.has(original))) files[path] = entry.bytes()
  }
  return files
}

/** What the page cannot start without, and what the About dialog links to. */
const NEEDED = {
  'lightcraft_web.js': 'the page loads it',
  'lightcraft_web_bg.wasm': 'the page loads it',
  'worker.js': 'the page renders photos in it',
  'LICENSE-MIT': 'the About dialog links to it',
  'LICENSE-APACHE': 'the About dialog links to it',
  'NOTICE': 'the About dialog links to it'
}

/**
 * What must hold for the release to work on this host, checked before anything is installed:
 * a page that only asks for files beside it (so it runs under /editor/), no file Cloudflare
 * would refuse that cannot be stored as parts, and the files this site counts on.
 */
function inspect(files) {
  const problems = []
  const page = files['index.html']
  if (!page) return ['index.html is missing']

  const absolute = nonRelativeUrls(page.toString('utf8'))
  if (absolute.length) problems.push(`index.html asks for files by absolute URL, which breaks under /editor/: ${absolute.join(', ')}`)

  const paths = Object.keys(files)
  if (paths.some(path => path === SPLIT_DIR || path.startsWith(`${SPLIT_DIR}/`))) {
    problems.push(`the release has a ${SPLIT_DIR}/ of its own: that is where this site keeps the parts of large files`)
  }
  // The parts and their manifest add a handful to the count.
  if (paths.length + 16 > MAX_ASSET_FILES) problems.push(`${paths.length} files: Cloudflare takes at most ${MAX_ASSET_FILES} in one Worker`)

  for (const [path, bytes] of Object.entries(files)) {
    const split = splitProblem(path, bytes.length)
    if (split) problems.push(split)
  }
  for (const [path, why] of Object.entries(NEEDED)) {
    if (!files[path]) problems.push(`${path} is missing: ${why}`)
  }
  return problems
}

function manifest(files) {
  return Object.fromEntries(Object.keys(files).sort().map(path => [path, { size: files[path].length, sha256: sha256(files[path]) }]))
}

async function removeDir(dir) {
  // Windows holds a file for a moment after a dev server or a virus scanner read it.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

/**
 * Writes the files beside the live folder, then swaps the two: a failure leaves the old one.
 * A file over Cloudflare's limit is written as its parts, and listed in the manifest beside them.
 * The manifest is written even when it lists nothing: it also says how large a first visit is,
 * which nuxt.config.ts reads for the page.
 */
async function install(files) {
  await removeDir(STAGING_DIR)
  const put = async (path, bytes) => {
    const target = join(STAGING_DIR, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes)
  }
  const split = {}
  for (const [path, bytes] of Object.entries(files)) {
    if (!needsSplit(bytes.length)) {
      await put(path, bytes)
      continue
    }
    log(`${path} is ${formatBytes(bytes.length)}: compressing it to store as parts`)
    const { entry, parts } = splitFile(path, bytes)
    for (const [name, part] of Object.entries(parts)) await put(`${SPLIT_DIR}/${name}`, part)
    split[path] = entry
    log(`${path}: ${entry.parts.length} parts, ${formatBytes(entry.encodedSize)} gzipped`)
  }
  const note = 'Files of the release that are over Cloudflare\'s 25 MiB limit, stored as the parts of one gzip stream, and about how many bytes a first visit downloads. Written by scripts/lightcraft.mjs; read by server/utils/editorSplit.ts and nuxt.config.ts.'
  await put(SPLIT_MANIFEST, `${JSON.stringify({ note, firstVisitBytes: firstVisitBytes(files, split), files: split }, null, 2)}\n`)
  await removeDir(EDITOR_DIR)
  await rename(STAGING_DIR, EDITOR_DIR)
}

async function listFiles(dir, base = dir) {
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...await listFiles(full, base))
    else found.push(relative(base, full).split(sep).join('/'))
  }
  return found
}

/** How public/editor/ differs from the pin: an empty list means it is exactly the release. */
async function differences(lock) {
  try {
    await stat(EDITOR_DIR)
  }
  catch {
    return ['public/editor/ does not exist']
  }
  const problems = []
  const present = new Set(await listFiles(EDITOR_DIR))

  let split = {}
  if (present.delete(SPLIT_MANIFEST)) {
    try {
      split = JSON.parse(await readFile(join(EDITOR_DIR, SPLIT_MANIFEST), 'utf8')).files ?? {}
    }
    catch {
      problems.push(`${SPLIT_MANIFEST} cannot be read`)
    }
  }

  for (const [path, expected] of Object.entries(lock.files)) {
    const entry = split[path]
    if (entry) {
      // Stored as parts: put together, they must make the file the pin names.
      delete split[path]
      const missing = entry.parts.filter(part => !present.delete(`${SPLIT_DIR}/${part.name}`))
      if (missing.length) {
        problems.push(`${path}: ${missing.length} of its ${entry.parts.length} parts are missing`)
        continue
      }
      if (entry.size !== expected.size || entry.sha256 !== expected.sha256) {
        problems.push(`${path}: its parts are those of another file`)
        continue
      }
      try {
        joinParts(path, entry, name => readFileSync(join(EDITOR_DIR, SPLIT_DIR, name)))
      }
      catch (error) {
        problems.push(error.message)
      }
      continue
    }
    if (!present.delete(path)) {
      problems.push(`${path} is missing`)
      continue
    }
    const bytes = await readFile(join(EDITOR_DIR, path))
    if (bytes.length > MAX_ASSET_BYTES) problems.push(`${path} is over Cloudflare's 25 MiB limit for one file`)
    if (sha256(bytes) !== expected.sha256) problems.push(`${path} differs from the release`)
  }
  for (const path of Object.keys(split)) problems.push(`${SPLIT_MANIFEST} lists ${path}, which is not part of the release`)
  for (const path of present) problems.push(`${path} is not part of the release`)
  return problems
}

function summary(files) {
  const sizes = Object.entries(files).map(([path, file]) => [path, file.size ?? file.length])
  const total = sizes.reduce((sum, [, size]) => sum + size, 0)
  const stored = sizes.filter(([, size]) => !needsSplit(size))
  const [largestPath, largestSize] = stored.reduce((a, b) => (b[1] > a[1] ? b : a))
  const split = sizes.filter(([, size]) => needsSplit(size))
  return `${sizes.length} files, ${formatBytes(total)}; `
    + (split.length ? `${split.map(([path, size]) => `${path} (${formatBytes(size)})`).join(', ')} stored as parts; largest other file ` : 'largest ')
    + `${largestPath} at ${formatBytes(largestSize)} (limit 25 MiB)`
}

async function update(args) {
  const dryRun = args.includes('--dry-run')
  const allowUnverified = args.includes('--allow-unverified')
  const wanted = args.find(arg => !arg.startsWith('--'))
  const lock = await readLock()

  const found = await findRelease(wanted)
  const { version, release, asset } = found
  log(`${release.tag_name}, published ${release.published_at.slice(0, 10)}${lock ? ` (pinned: ${lock.version})` : ''}`)

  const published = await publishedChecksum(found)
  if (!published && !allowUnverified) {
    throw new Error(`${release.tag_name} publishes no checksum for ${asset.name}. Pass --allow-unverified to install it anyway.`)
  }

  log(`downloading ${asset.name} (${formatBytes(asset.size)})`)
  const zip = await download(asset.browser_download_url)
  const checksum = sha256(zip)
  if (published && checksum !== published.checksum) {
    throw new Error(`${asset.name} does not match its published checksum.\n  expected ${published.checksum} (${published.source})\n  received ${checksum}\nNothing was installed.`)
  }
  log(published ? `sha256 ${checksum} matches ${published.source}` : `sha256 ${checksum} (unverified: no published checksum)`)

  const files = unpack(zip, version)
  const problems = inspect(files)
  if (problems.length) throw new Error(`${release.tag_name} cannot be hosted here:\n  ${problems.join('\n  ')}\nNothing was installed.`)
  log(summary(files))

  if (dryRun) {
    log('dry run: nothing was changed')
    return
  }

  await install(files)
  const next = {
    version,
    tag: release.tag_name,
    publishedAt: release.published_at,
    asset: asset.name,
    url: asset.browser_download_url,
    size: zip.length,
    sha256: checksum,
    verifiedAgainst: published?.source ?? null,
    files: manifest(files)
  }
  await writeFile(LOCK_FILE, `${JSON.stringify(next, null, 2)}\n`)
  log(`installed ${version} into public/editor/ and pinned it in lightcraft.lock.json`)
  if (lock && lock.version !== version) log(`was ${lock.version}: see https://github.com/${UPSTREAM_REPO}/compare/${lock.tag}...${release.tag_name}`)
}

async function ensure() {
  const lock = await readLock()
  if (!lock) throw new Error('lightcraft.lock.json is missing. Run `pnpm update:lightcraft` to install a release and pin it.')

  const before = await differences(lock)
  if (!before.length) {
    log(`${lock.version} is installed (${summary(lock.files)})`)
    return
  }

  log(`public/editor/ is not release ${lock.version} (${before[0]}${before.length > 1 ? `, and ${before.length - 1} more` : ''}): installing it`)
  const zip = await download(lock.url ?? assetUrl(lock.version))
  const checksum = sha256(zip)
  if (checksum !== lock.sha256) {
    throw new Error(`${lock.asset} is not the archive that was pinned.\n  pinned   ${lock.sha256}\n  received ${checksum}\nNothing was installed.`)
  }
  await install(unpack(zip, lock.version))

  const after = await differences(lock)
  if (after.length) throw new Error(`The installed files differ from lightcraft.lock.json:\n  ${after.join('\n  ')}`)
  log(`installed ${lock.version} (${summary(lock.files)})`)
}

async function verify() {
  const lock = await readLock()
  if (!lock) throw new Error('lightcraft.lock.json is missing.')
  const problems = await differences(lock)
  if (problems.length) throw new Error(`public/editor/ is not release ${lock.version}:\n  ${problems.join('\n  ')}\nRun \`node scripts/lightcraft.mjs ensure\` to restore it.`)
  log(`public/editor/ is release ${lock.version}, every file as published (${summary(lock.files)})`)
}

const [command, ...args] = process.argv.slice(2)
const commands = { update, ensure, verify }

try {
  if (!commands[command]) throw new Error(`Usage: node scripts/lightcraft.mjs <update [version] [--dry-run] | ensure | verify>`)
  await commands[command](args)
}
catch (error) {
  console.error(`lightcraft: ${error.message}`)
  process.exitCode = 1
}
