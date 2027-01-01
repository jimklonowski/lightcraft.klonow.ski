// The installer's own logic (scripts/lib/release.mjs), the response that puts a large file back
// together (server/utils/editorSplit.ts), and the facts the site rests on: the pin, and the
// header rules that have to stay true to it. No network; the release itself is checked by
// `pnpm verify:lightcraft`.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { crc32, deflateRawSync, gunzipSync, gzipSync } from 'node:zlib'
import {
  MAX_ASSET_BYTES, PART_BYTES, assetName, assetUrl, checksumFor, firstVisitBytes, hasContentHash, isNotice,
  isPrecompressedCopy, joinParts, matchesPattern, needsSplit, nonRelativeUrls, normalizeVersion, partName, readZip, sha256,
  sitePath, splitFile, splitProblem
} from '../scripts/lib/release.mjs'
import { splitResponse } from '../server/utils/editorSplit.ts'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

/** A zip of the given files, written the way `zip` writes one: enough to read back. */
function makeZip(files, { store = false, mode = 0o100644 } = {}) {
  const locals = []
  const central = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const packed = store ? data : deflateRawSync(data)
    const nameBytes = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(store ? 0 : 8, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(store ? 0 : 8, 10)
    entry.writeUInt32LE(crc32(data), 16)
    entry.writeUInt32LE(packed.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE((mode << 16) >>> 0, 38)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, packed)
    central.push(entry, nameBytes)
    offset += 30 + nameBytes.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

test('a version is a plain release number, with or without the v', () => {
  assert.equal(normalizeVersion('v0.24.0'), '0.24.0')
  assert.equal(normalizeVersion('0.24.0'), '0.24.0')
  assert.throws(() => normalizeVersion('v0.24.1-nightly.20261226.51996635963.1.g3b552152b099'), /not a stable/)
  assert.throws(() => normalizeVersion('latest'), /not a stable/)
  assert.throws(() => normalizeVersion('0.24.0/../../x'), /not a stable/)
})

test('the archive is named and fetched by version alone', () => {
  assert.equal(assetName('0.24.0'), 'lightcraft-web-0.24.0.zip')
  assert.equal(assetUrl('0.24.0'), 'https://github.com/storytold/lightcraft/releases/download/v0.24.0/lightcraft-web-0.24.0.zip')
})

test('a checksum is read from SHA256SUMS.txt by exact file name', () => {
  const a = 'a'.repeat(64)
  const b = 'B'.repeat(64)
  const sums = `${a}  lightcraft-0.24.0-linux-x86_64.deb\r\n${b} *lightcraft-web-0.24.0.zip\n`
  assert.equal(checksumFor(sums, 'lightcraft-web-0.24.0.zip'), b.toLowerCase())
  assert.equal(checksumFor(sums, 'lightcraft-0.24.0-linux-x86_64.deb'), a)
  assert.equal(checksumFor(sums, 'web-0.24.0.zip'), null)
  assert.equal(checksumFor('not a checksum file', 'lightcraft-web-0.24.0.zip'), null)
})

test('a zip is read back byte for byte, deflated or stored', () => {
  const files = { 'site/index.html': '<p>hello</p>'.repeat(500), 'site/snippets/ab/inline0.js': 'export {}', 'site/empty': '' }
  for (const store of [false, true]) {
    const entries = readZip(makeZip(files, { store }))
    assert.deepEqual(entries.map(e => e.name), Object.keys(files))
    for (const entry of entries) assert.equal(entry.bytes().toString(), files[entry.name])
  }
})

test('a damaged or unusual zip is refused, not guessed at', () => {
  const zip = makeZip({ 'site/a.txt': 'some text that is long enough to be worth deflating, some text' }, { store: true })
  const flipped = Buffer.from(zip)
  flipped[40] ^= 0xff
  assert.throws(() => readZip(flipped)[0].bytes(), /checksum mismatch/)
  assert.throws(() => readZip(Buffer.from('not a zip at all, just some bytes')), /Not a zip/)
  assert.throws(() => readZip(makeZip({ 'site/link': 'target' }, { mode: 0o120777 })), /symbolic link/)
})

test('files land under the site, and nothing lands outside it', () => {
  const root = 'lightcraft-web-0.24.0'
  assert.equal(sitePath(`${root}/index.html`, root), 'index.html')
  assert.equal(sitePath(`${root}/snippets/x/inline0.js`, root), 'snippets/x/inline0.js')
  assert.equal(sitePath(`${root}/snippets/`, root), null)
  // Sample server configuration for other hosts: not installed.
  assert.equal(sitePath(`${root}/_headers`, root), null)
  assert.equal(sitePath(`${root}/.htaccess`, root), null)
  assert.throws(() => sitePath(`${root}/../../etc/passwd`, root), /unsafe/)
  assert.throws(() => sitePath('/etc/passwd', root), /unsafe/)
  assert.throws(() => sitePath('C:\\Windows\\x', root), /unsafe/)
  assert.throws(() => sitePath('elsewhere/index.html', root), /outside/)
})

test('the compressed copies the release ships of its own files are left out', () => {
  const paths = new Set(['index.html', 'index.html.gz', 'index.html.br', 'lightcraft_web_bg.wasm', 'lightcraft_web_bg.wasm.br', 'sample.raw.gz'])
  const has = path => paths.has(path)
  assert.ok(isPrecompressedCopy('index.html.gz', has))
  assert.ok(isPrecompressedCopy('index.html.br', has))
  assert.ok(isPrecompressedCopy('lightcraft_web_bg.wasm.br', has))
  assert.ok(!isPrecompressedCopy('index.html', has))
  // A compressed file with nothing beside it is not a copy of anything: it is installed.
  assert.ok(!isPrecompressedCopy('sample.raw.gz', has))
})

test('a page that would break under /editor/ is caught', () => {
  // As the release's page has it: an import, a module handed over, two fetches, an empty icon.
  const relative = `<link rel="icon" href="data:,"><script type="module">import init, { start } from "./lightcraft_web.js";
    const font = fetch("./lightcraft_zh_hans.otf"); WebAssembly.compileStreaming(fetch("./lightcraft_web_bg.wasm"));
    await init({ module_or_path: './web_bg.wasm' })</script><a href="">Reload</a><a href="#top">Top</a>`
  assert.deepEqual(nonRelativeUrls(relative), [])
  assert.deepEqual(nonRelativeUrls('<script>fetch("/lightcraft_web_bg.wasm")</script>'), ['/lightcraft_web_bg.wasm'])
  assert.deepEqual(nonRelativeUrls('<script>fetch("https://cdn.example.com/font.otf")</script>'), ['https://cdn.example.com/font.otf'])
  assert.deepEqual(nonRelativeUrls('<script src="/boot.js"></script>'), ['/boot.js'])
  assert.deepEqual(nonRelativeUrls('<link href="https://cdn.example.com/x.css">'), ['https://cdn.example.com/x.css'])
  assert.deepEqual(nonRelativeUrls('<script type="module">import init from "/boot.js"</script>'), ['/boot.js'])
  // The release's own page, when it is installed.
  try {
    assert.deepEqual(nonRelativeUrls(read('public/editor/index.html')), [])
  }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
})

test('a header pattern is read as Cloudflare reads it', () => {
  assert.ok(matchesPattern('/editor/*', '/editor/lightcraft_web.js'))
  assert.ok(matchesPattern('/editor/*', '/editor/snippets/eframe-d31a8450ea12dfc1/inline0.js'))
  assert.ok(matchesPattern('/editor/NOTICE', '/editor/NOTICE'))
  assert.ok(!matchesPattern('/editor/NOTICE', '/editor/NOTICE.txt'))
  // `:name` is one segment of the path, and `*` the rest of it.
  assert.ok(matchesPattern('/editor/:file', '/editor/worker.js'))
  assert.ok(!matchesPattern('/editor/:file', '/editor/snippets/x/inline0.js'))
  // A dot in a pattern is a dot.
  assert.ok(!matchesPattern('/editor/HOSTING.md', '/editor/HOSTINGxmd'))
})

test('a content hash is a run of hex digits set off in the name, and LightCraft\'s names have none', () => {
  assert.ok(hasContentHash('app-f7e54b34a5fef7fa.js'))
  assert.ok(hasContentHash('app-f7e54b34a5fef7fa_bg.wasm'))
  for (const path of ['lightcraft_web_bg.wasm', 'lightcraft_web.js', 'worker.js', 'index.html', 'lightcraft_zh_hans.otf', 'NOTICE']) {
    assert.ok(!hasContentHash(path), path)
  }
  // A hash in a folder's name says nothing of the file in it.
  assert.ok(!hasContentHash('snippets/eframe-d31a8450ea12dfc1/inline0.js'))
})

test('only a .wasm over the limit is stored as parts', () => {
  assert.ok(!needsSplit(MAX_ASSET_BYTES))
  assert.ok(needsSplit(MAX_ASSET_BYTES + 1))
  assert.ok(PART_BYTES < MAX_ASSET_BYTES)
  const big = MAX_ASSET_BYTES + 1
  // With or without a hash in its name: without one it is sent to be asked for again.
  assert.equal(splitProblem('lightcraft_web_bg.wasm', big), null)
  assert.equal(splitProblem('app-f7e54b34a5fef7fa_bg.wasm', big), null)
  assert.equal(splitProblem('lightcraft_zh_hans.otf', 16_437_364), null)
  assert.match(splitProblem('lightcraft_zh_hans.otf', big), /only \.wasm files/)
})

/** Bytes that gzip does not shrink to nothing, so a small part size still makes several parts. */
const sample = () => Buffer.concat([randomBytes(3000), Buffer.alloc(2000, 7), randomBytes(1500)])

test('a file cut into parts goes back together as it was', () => {
  const bytes = sample()
  const path = 'lightcraft_web_bg.wasm'
  const { entry, parts } = splitFile(path, bytes, { partBytes: 1000 })
  assert.ok(entry.parts.length > 3)
  assert.deepEqual(entry.parts.map(p => p.name), entry.parts.map((_, i) => partName(path, i)))
  assert.ok(entry.parts.every(p => p.size <= 1000 && p.size === parts[p.name].length))
  assert.equal(entry.encodedSize, entry.parts.reduce((sum, p) => sum + p.size, 0))
  assert.deepEqual({ size: entry.size, sha256: entry.sha256, type: entry.type, immutable: entry.immutable, encoding: entry.encoding },
    { size: bytes.length, sha256: sha256(bytes), type: 'application/wasm', immutable: false, encoding: 'gzip' })
  assert.ok(joinParts(path, entry, name => parts[name]).equals(bytes))
  // A name that changes with the contents may be kept for good.
  assert.equal(splitFile('app-f7e54b34a5fef7fa_bg.wasm', bytes, { partBytes: 1000 }).entry.immutable, true)

  // A part that is short, swapped or changed is an error, never a different file.
  const [first, second] = entry.parts
  assert.throws(() => joinParts(path, entry, name => (name === first.name ? parts[name].subarray(1) : parts[name])), /bytes, expected/)
  assert.throws(() => joinParts(path, entry, name => parts[name === first.name ? second.name : name === second.name ? first.name : name]))
  const changed = Buffer.from(parts[second.name])
  changed[10] ^= 0xff
  assert.throws(() => joinParts(path, entry, name => (name === second.name ? changed : parts[name])))
})

/** A part as the asset store or the disk gives it: a stream, in small chunks. */
function streamOf(bytes, chunk = 333) {
  let at = 0
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close()
      controller.enqueue(new Uint8Array(bytes.subarray(at, at += chunk)))
    }
  })
}

test('the parts are sent as one response: the gzip stream as stored, which inflates to the file', async () => {
  const bytes = sample()
  const { entry, parts } = splitFile('lightcraft_web_bg.wasm', bytes, { partBytes: 1000 })
  const opened = []
  const open = async (name) => {
    opened.push(name)
    return streamOf(parts[name])
  }
  const get = { method: 'GET', headers: new Headers() }

  const response = await splitResponse(get, entry, open)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/wasm')
  assert.equal(response.headers.get('content-encoding'), 'gzip')
  assert.equal(response.headers.get('content-length'), String(entry.encodedSize))
  // The name is the same in every release, so a browser keeps the file and asks each time.
  assert.equal(response.headers.get('cache-control'), 'no-cache')
  assert.match(response.headers.get('etag'), /^"[0-9a-f]{32}-gzip"$/)
  // The first part is opened before the response exists, the rest only as the body is read.
  assert.deepEqual(opened, [entry.parts[0].name])
  const sent = Buffer.from(await new Response(response.body).arrayBuffer())
  assert.deepEqual(opened, entry.parts.map(p => p.name))
  assert.ok(sent.equals(Buffer.concat(entry.parts.map(p => parts[p.name]))), 'the body is the parts, in order, untouched')
  assert.ok(gunzipSync(sent).equals(bytes), 'and it inflates to the file')

  const etag = response.headers.get('etag')
  const again = await splitResponse({ method: 'GET', headers: new Headers({ 'if-none-match': `W/${etag}` }) }, entry, open)
  assert.equal(again.status, 304)
  assert.equal(again.body, null)

  const head = await splitResponse({ method: 'HEAD', headers: new Headers() }, entry, open)
  assert.deepEqual([head.status, head.body, head.headers.get('content-length')], [200, null, String(entry.encodedSize)])
  assert.equal((await splitResponse({ method: 'POST', headers: new Headers() }, entry, open)).status, 405)

  // Another release's file under the same name is another ETag: it is sent, not a 304.
  const other = { ...entry, sha256: sha256(Buffer.from('another release')) }
  const changed = await splitResponse({ method: 'GET', headers: new Headers({ 'if-none-match': etag }) }, other, open)
  assert.equal(changed.status, 200)
  await changed.body.cancel()

  // A file whose name carries a hash of its contents is kept for good.
  const hashed = await splitResponse(get, { ...entry, immutable: true }, open)
  assert.equal(hashed.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  await hashed.body.cancel()
})

test('a part that cannot be read is an error, not a short file', async () => {
  const { entry, parts } = splitFile('lightcraft_web_bg.wasm', sample(), { partBytes: 1000 })
  const get = { method: 'GET', headers: new Headers() }

  // Before the first byte: a status of its own, and nothing a browser would keep.
  const missing = await splitResponse(get, entry, async () => {
    throw new Error('404')
  })
  assert.equal(missing.status, 502)
  assert.equal(missing.headers.get('cache-control'), 'no-store')

  // Midway: the body breaks off, and reading it fails rather than ending early.
  const broken = await splitResponse(get, entry, async (name) => {
    if (name === entry.parts[2].name) throw new Error('404')
    return streamOf(parts[name])
  })
  assert.equal(broken.status, 200)
  await assert.rejects(new Response(broken.body).arrayBuffer())
})

/** The rules of public/_headers: `[{ pattern, headers: { name: value } }]`, names in lower case. */
function headerRules() {
  const rules = []
  for (const line of read('public/_headers').split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (!/^\s/.test(line)) rules.push({ pattern: line.trim(), headers: {} })
    else {
      const [, name, value] = /^\s+([^:]+):\s*(.*)$/.exec(line)
      rules.at(-1).headers[name.toLowerCase()] = value
    }
  }
  return rules
}

test('a first visit is the app as it travels, without the notices', () => {
  for (const path of ['NOTICE', 'LICENSE-MIT', 'LICENSE-APACHE', 'README.md', 'HOSTING.md', 'OFL-Inter.txt']) assert.ok(isNotice(path), path)
  for (const path of ['index.html', 'lightcraft_web.js', 'lightcraft_web_bg.wasm', 'worker.js', 'lightcraft_zh_hans.otf', 'snippets/x/inline0.js']) {
    assert.ok(!isNotice(path), path)
  }
  const wasm = sample()
  const page = Buffer.from('<p>hello</p>'.repeat(200))
  const files = { 'index.html': page, 'lightcraft_web_bg.wasm': wasm, 'NOTICE': Buffer.alloc(5000, 65) }
  const { entry } = splitFile('lightcraft_web_bg.wasm', wasm, { partBytes: 1000 })
  // The file stored as parts counts as its gzip stream, the page as gzip would send it, the notice not at all.
  assert.equal(firstVisitBytes(files, { 'lightcraft_web_bg.wasm': entry }), entry.encodedSize + gzipSync(page).length)
  assert.ok(gzipSync(page).length < page.length / 10)
})

test('public/_headers marks nothing under /editor/ as immutable', () => {
  // Upstream's guide: the file names do not change between versions, so a browser that kept one
  // for good would run an old module after an upgrade, or old glue beside a new module.
  const immutable = headerRules().filter(rule => /immutable/.test(rule.headers['cache-control'] ?? '')).map(rule => rule.pattern)
  assert.deepEqual(immutable, [])
  // Nitro appends its own rules unless this file already has a catch-all (`/* `): keep it so.
  assert.ok(!/^\/\* /m.test(read('public/_headers')))
})

test('the pinned release fits the host', () => {
  const lock = JSON.parse(read('lightcraft.lock.json'))
  assert.equal(lock.version, normalizeVersion(lock.tag))
  assert.equal(lock.asset, assetName(lock.version))
  assert.equal(lock.url, assetUrl(lock.version))
  assert.match(lock.sha256, /^[0-9a-f]{64}$/)
  const rules = headerRules()
  const paths = new Set(Object.keys(lock.files))
  for (const [path, file] of Object.entries(lock.files)) {
    // Over Cloudflare's limit only if it can be stored as parts.
    assert.equal(splitProblem(path, file.size), null)
    // Upstream's sample server configuration and its compressed copies are not installed.
    assert.ok(!['_headers', '.htaccess'].includes(path), path)
    assert.ok(!isPrecompressedCopy(path, original => paths.has(original)), `${path} is a compressed copy`)

    // What public/_headers says of it: no header set twice (Cloudflare would send both values,
    // joined with a comma), and never `immutable` for a name that has no hash in it.
    const matching = rules.filter(rule => matchesPattern(rule.pattern, `/editor/${path}`))
    const names = matching.flatMap(rule => Object.keys(rule.headers))
    assert.deepEqual(names, [...new Set(names)], `${path}: a header is set by two rules`)
    const immutable = matching.some(rule => /immutable/.test(rule.headers['cache-control'] ?? ''))
    assert.ok(!immutable || hasContentHash(path), `${path}: immutable without a hash in its name`)
  }
  const needed = ['index.html', 'lightcraft_web.js', 'lightcraft_web_bg.wasm', 'worker.js', 'LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']
  for (const path of needed) assert.ok(lock.files[path], `${path} is missing from the release`)
  // The notices the About dialog links to are sent as text, to be read and not downloaded.
  for (const path of ['LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']) {
    const type = rules.find(rule => matchesPattern(rule.pattern, `/editor/${path}`) && rule.headers['content-type'])?.headers['content-type']
    assert.match(type ?? '', /^text\/plain/, path)
  }
})

test('the link-preview picture is there, and the size the tags say', () => {
  // public/og/home.png, drawn by `pnpm og`; app/app.vue points the page's tags at it.
  const png = readFileSync(new URL('../public/og/home.png', import.meta.url))
  assert.equal(png.toString('latin1', 1, 4), 'PNG')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630])
  assert.match(read('app/app.vue'), /image: '\/og\/home\.png'/)
})
