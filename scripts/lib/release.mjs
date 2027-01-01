// The parts of scripts/lightcraft.mjs that touch no network and no disk, so tests/ can hold them
// to their word. Plain JavaScript: node runs this file as it is.
import { createHash } from 'node:crypto'
import { crc32, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib'

export const UPSTREAM_REPO = 'storytold/lightcraft'

/** Cloudflare refuses any static asset larger than this (Workers and Pages alike). */
export const MAX_ASSET_BYTES = 25 * 1024 * 1024

/** The size of one stored part of a file that is over the limit: room to spare under it. */
export const PART_BYTES = 20 * 1024 * 1024

/** Cloudflare's limit on the files of one Worker version, on the free plan. */
export const MAX_ASSET_FILES = 20_000

/**
 * Where the parts are kept, beside the release's own files: public/editor/_split/. The folder is
 * this site's, not upstream's: a release that brought its own `_split/` would be refused.
 */
export const SPLIT_DIR = '_split'
export const SPLIT_MANIFEST = `${SPLIT_DIR}/manifest.json`

/**
 * Files of the release that are not installed: sample server configuration for other hosts.
 * Cloudflare reads `_headers` at the root of the site only (public/_headers here).
 */
export const SKIPPED_FILES = new Set(['_headers', '.htaccess'])

/**
 * The release also ships every file a second and third time, compressed (`x.gz`, `x.br`), for
 * servers that send such a copy in the file's place (nginx `gzip_static`). Cloudflare does not:
 * it compresses what it sends by itself, and would store these 65 MB only to serve them to nobody.
 * So a `.gz` or `.br` is left out, but only when the file it is a copy of is in the release too:
 * a compressed file that stands alone is a file like any other. `has` says whether a path is in
 * the release.
 */
export function isPrecompressedCopy(path, has) {
  const original = /^(.+)\.(?:gz|br)$/.exec(path)?.[1]
  return !!original && has(original)
}

/** Whether a `_headers` pattern (without its leading path) covers a file, as Cloudflare reads it. */
export function matchesPattern(pattern, path) {
  const source = pattern
    .split(/(\*|:[a-z]\w*)/i)
    .map((piece) => {
      if (piece === '*') return '.*'
      if (/^:[a-z]\w*$/i.test(piece)) return '[^/]+'
      return piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
  return new RegExp(`^${source}$`).test(path)
}

/**
 * Whether a file's name changes when its contents do: a run of hex digits set off in it, as
 * wasm-bindgen and Trunk write one (`app-f7e54b34a5fef7fa_bg.wasm`). No file of LightCraft's
 * release has such a name today (`lightcraft_web_bg.wasm` is the same name in every version),
 * which is why nothing under /editor/ is sent as `immutable`. If a later release starts hashing
 * its names, the file that is stored as parts is sent as `immutable` from then on by itself.
 */
export function hasContentHash(path) {
  return /-[0-9a-f]{12,}[._]/.test(path.split('/').pop())
}

/** `v0.24.0` or `0.24.0` → `0.24.0`. Anything that is not a plain release number is refused. */
export function normalizeVersion(input) {
  const version = String(input ?? '').trim().replace(/^v/, '')
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`"${input}" is not a stable LightCraft version (expected something like 0.24.0)`)
  }
  return version
}

export const releaseTag = version => `v${version}`
export const assetName = version => `lightcraft-web-${version}.zip`
export const assetUrl = (version, name = assetName(version)) =>
  `https://github.com/${UPSTREAM_REPO}/releases/download/${releaseTag(version)}/${name}`

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * The checksum a `SHA256SUMS.txt` (the output of `sha256sum`) gives for one file, or null.
 * A line is `<64 hex>  <name>`, the name starred when the file was read as binary.
 */
export function checksumFor(sums, name) {
  for (const line of String(sums).split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (match && match[2] === name) return match[1].toLowerCase()
  }
  return null
}

/**
 * Where a zip entry lands under the site, or null for one that is skipped. The release keeps
 * everything in one folder named after itself (`lightcraft-web-0.24.0/`), which is dropped.
 * An entry that tries to leave the folder it is extracted into is an error, not a skip.
 */
export function sitePath(entryName, root) {
  const name = entryName.replaceAll('\\', '/')
  if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').includes('..')) {
    throw new Error(`The archive holds an unsafe path: ${entryName}`)
  }
  if (name.endsWith('/')) return null
  if (!name.startsWith(`${root}/`)) throw new Error(`The archive holds a file outside ${root}/: ${entryName}`)
  const path = name.slice(root.length + 1)
  return SKIPPED_FILES.has(path) ? null : path
}

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50

/**
 * The files of a zip, in the order its directory lists them: `{ name, bytes() }`. Enough of the
 * format for a release archive (stored and deflated entries); what it does not read it refuses,
 * so nothing is extracted on a guess. Each file's CRC-32 is checked as it is read.
 */
export function readZip(zip) {
  let end = zip.length - 22
  while (end >= 0 && zip.readUInt32LE(end) !== EOCD) end--
  if (end < 0) throw new Error('Not a zip archive (no end-of-directory record)')

  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  if (count === 0xffff || at === 0xffffffff) throw new Error('Zip64 archives are not supported')

  const entries = []
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== CENTRAL) throw new Error('The zip directory is damaged')
    const flags = zip.readUInt16LE(at + 8)
    const method = zip.readUInt16LE(at + 10)
    const expected = zip.readUInt32LE(at + 16)
    const packed = zip.readUInt32LE(at + 20)
    const size = zip.readUInt32LE(at + 24)
    const nameLength = zip.readUInt16LE(at + 28)
    const extraLength = zip.readUInt16LE(at + 30)
    const commentLength = zip.readUInt16LE(at + 32)
    const attributes = zip.readUInt32LE(at + 38)
    const offset = zip.readUInt32LE(at + 42)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + extraLength + commentLength

    if (flags & 1) throw new Error(`${name} is encrypted`)
    if (method !== 0 && method !== 8) throw new Error(`${name} uses an unsupported compression method (${method})`)
    // The high 16 bits are the Unix mode when the archive was made on one: 0o120000 is a link.
    if (((attributes >>> 16) & 0o170000) === 0o120000) throw new Error(`${name} is a symbolic link`)

    entries.push({
      name,
      size,
      bytes() {
        if (zip.readUInt32LE(offset) !== LOCAL) throw new Error(`${name}: damaged entry`)
        const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28)
        const raw = zip.subarray(start, start + packed)
        const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) })
        if (data.length !== size) throw new Error(`${name}: expected ${size} bytes, found ${data.length}`)
        if (crc32(data) !== expected) throw new Error(`${name}: checksum mismatch inside the archive`)
        return data
      }
    })
  }
  return entries
}

/**
 * URLs in the release's page that would break under a path prefix or call another host: the
 * `src` and `href` attributes, the module imports and the `fetch` calls that are not relative.
 * An empty list means the page can be served from /editor/ as it is.
 */
export function nonRelativeUrls(html) {
  const found = []
  const patterns = [
    /\b(?:src|href)\s*=\s*["']([^"']*)["']/gi,
    /\bfrom\s+["']([^"']+)["']/g,
    /\bmodule_or_path\s*:\s*["']([^"']+)["']/g,
    /\bfetch\(\s*["']([^"']+)["']/g
  ]
  for (const pattern of patterns) {
    for (const [, url] of html.matchAll(pattern)) {
      // A `data:` URL is its own contents (the page's empty icon): it asks nobody for anything.
      if (/^data:/i.test(url)) continue
      if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('/')) found.push(url)
    }
  }
  return found
}

// ── Files over the limit ─────────────────────────────────────────────────────────────────────
//
// Cloudflare stores no file over 25 MiB, and the editor's WebAssembly is more than twice that.
// Such a file is kept as parts: gzipped once, and the gzip stream cut every 20 MiB. Nothing in the
// release is changed to suit: its page still asks for the one file by its own name, and the
// Worker answers that address by sending the parts in order (server/utils/editorSplit.ts), still
// gzipped, which every browser undoes as it does any compressed response. What reaches the page
// is the file upstream published, byte for byte; only how it is stored differs.

/** What the Worker says a file is. Only what is listed can be split: nothing is sent on a guess. */
const SPLIT_TYPES = { '.wasm': 'application/wasm' }

export const needsSplit = size => size > MAX_ASSET_BYTES

/** Why a file that is over the limit cannot be stored as parts, or null when it can. */
export function splitProblem(path, size) {
  if (!needsSplit(size)) return null
  const extension = /\.[a-z0-9]+$/i.exec(path)?.[0].toLowerCase()
  if (!SPLIT_TYPES[extension]) {
    return `${path} is ${formatBytes(size)}, over Cloudflare's 25 MiB limit for one file, and only ${Object.keys(SPLIT_TYPES).join(', ')} files are stored as parts`
  }
  return null
}

/** `lightcraft_web_bg.wasm`, 1 → `lightcraft_web_bg.wasm.gz.part-001` (in SPLIT_DIR). */
export function partName(path, index) {
  return `${path.replaceAll('/', '--')}.gz.part-${String(index).padStart(3, '0')}`
}

/**
 * A file as parts: `entry` is its line in the manifest (what the Worker needs to send it and what
 * `joinParts` needs to check it), `parts` the bytes of each part by name. `gzip` is the file
 * already compressed, when the caller has it; `partBytes` is for tests.
 */
export function splitFile(path, bytes, { partBytes = PART_BYTES, gzip } = {}) {
  const extension = /\.[a-z0-9]+$/i.exec(path)?.[0].toLowerCase()
  const packed = gzip ?? gzipSync(bytes, { level: 9 })
  const parts = {}
  const listed = []
  for (let at = 0, index = 0; at < packed.length; at += partBytes, index++) {
    const part = packed.subarray(at, Math.min(at + partBytes, packed.length))
    const name = partName(path, index)
    parts[name] = part
    listed.push({ name, size: part.length })
  }
  return {
    entry: {
      size: bytes.length,
      sha256: sha256(bytes),
      type: SPLIT_TYPES[extension] ?? 'application/octet-stream',
      immutable: hasContentHash(path),
      encoding: 'gzip',
      encodedSize: packed.length,
      parts: listed
    },
    parts
  }
}

/**
 * The file a manifest entry describes, put back together from its parts and checked against the
 * entry: every part the size it says, and the whole the size and SHA-256 it says. `readPart`
 * gives a part's bytes by name. Throws on any difference.
 */
export function joinParts(path, entry, readPart) {
  if (entry.encoding !== 'gzip') throw new Error(`${path}: unknown encoding "${entry.encoding}"`)
  const parts = entry.parts.map(({ name, size }) => {
    const bytes = readPart(name)
    if (bytes.length !== size) throw new Error(`${path}: part ${name} is ${bytes.length} bytes, expected ${size}`)
    if (bytes.length > MAX_ASSET_BYTES) throw new Error(`${path}: part ${name} is over Cloudflare's 25 MiB limit`)
    return bytes
  })
  const packed = Buffer.concat(parts)
  if (packed.length !== entry.encodedSize) throw new Error(`${path}: the parts are ${packed.length} bytes together, expected ${entry.encodedSize}`)
  const bytes = gunzipSync(packed, { maxOutputLength: Math.max(entry.size, 1) })
  if (bytes.length !== entry.size) throw new Error(`${path}: ${bytes.length} bytes once put together, expected ${entry.size}`)
  if (sha256(bytes) !== entry.sha256) throw new Error(`${path}: the parts do not make the file the manifest names`)
  return bytes
}

// ── What a first visit downloads ─────────────────────────────────────────────────────────────

/**
 * A file of the release that no visit fetches unless a reader asks for it: the licenses, the
 * notices and upstream's guides. Everything else is the app, and LightCraft's page fetches all of
 * it before it starts (the page, the loader, the WebAssembly, the render worker, the Chinese font).
 */
export function isNotice(path) {
  const name = path.split('/').pop()
  return /\.(?:md|txt)$/i.test(name) || /^(?:LICENSE|NOTICE)/.test(name)
}

/**
 * About how many bytes a first visit brings over the wire: every file that is not a notice, as
 * it travels. A file stored as parts travels as its gzip stream, whose size is known exactly
 * (`split` is the manifest's entries). The others are compressed by Cloudflare on the way, with
 * gzip or something better, so gzip's size stands in for theirs: a little over, never far under.
 */
export function firstVisitBytes(files, split = {}) {
  let total = 0
  for (const [path, bytes] of Object.entries(files)) {
    if (isNotice(path)) continue
    total += split[path]?.encodedSize ?? gzipSync(bytes).length
  }
  return total
}

export function formatBytes(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${Math.ceil(bytes / 1024)} KiB`
}
