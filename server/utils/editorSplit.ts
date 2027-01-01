// One file of LightCraft's release is too large for Cloudflare to store: the editor's
// WebAssembly, 61 MiB against a limit of 25 MiB for one static file. The installer
// (scripts/lightcraft.mjs) keeps it as parts instead: gzipped once, the gzip stream cut every
// 20 MiB, under public/editor/_split/, with a manifest that lists them.
//
// This is the other half: the answer to a request for that file under its own name. The parts
// are sent one after another as one response, still gzipped and said to be (`Content-Encoding`),
// which the browser undoes as it does for any compressed response. What the page receives is the
// file upstream published, byte for byte. Upstream's page and loader are not changed and do not
// know: they ask for one file and get it.
//
// Nothing here is Cloudflare's or Nitro's own: the Worker's entry (server/worker.ts) calls it
// with parts read from the asset store, and the dev server (server/dev/editorSplit.ts) with parts
// read from disk.

/** One line of public/editor/_split/manifest.json, as scripts/lib/release.mjs writes it. */
export interface SplitFile {
  /** Of the file itself, as published: what the parts make once put together and inflated. */
  size: number
  sha256: string
  /** The `Content-Type` it is sent with. */
  type: string
  /** Its name carries a hash of its contents, so a browser may keep it for good. Not so for
   *  LightCraft's WebAssembly, whose name is the same in every release: a browser keeps it and
   *  asks each time whether it is still the one (`no-cache`), which the `ETag` answers with a
   *  304 and no body. */
  immutable: boolean
  encoding: 'gzip'
  /** Of the gzip stream: the sum of the parts, and the response's `Content-Length`. */
  encodedSize: number
  parts: { name: string, size: number }[]
}

export interface SplitManifest {
  /** About what a first visit downloads (scripts/lib/release.mjs); the page says it while loading. */
  firstVisitBytes?: number
  files: Record<string, SplitFile>
}

export const SPLIT_DIR = '_split/'
export const SPLIT_MANIFEST = `${SPLIT_DIR}manifest.json`

/** A part's bytes, by its name in the manifest. Rejects when the part cannot be had. */
export type OpenPart = (name: string) => Promise<ReadableStream<Uint8Array>>

interface SplitRequest {
  method: string
  headers: Headers
}

// Two things of the Workers runtime that the standard types do not have. `FixedLengthStream` is
// an identity stream that knows its length, so the response goes out with a `Content-Length`
// (a browser can show how far along the download is) and a short body is an error, not a
// success. `encodeBody: 'manual'` says the body is already encoded as `Content-Encoding` names:
// without it the runtime would gzip the gzip.
type FixedLengthStreamClass = new (length: number) => TransformStream<Uint8Array, Uint8Array>
type EncodedResponseInit = ResponseInit & { encodeBody?: 'manual' | 'automatic' }

function joiner(length: number): TransformStream<Uint8Array, Uint8Array> {
  const Fixed = (globalThis as { FixedLengthStream?: FixedLengthStreamClass }).FixedLengthStream
  return Fixed ? new Fixed(length) : new TransformStream<Uint8Array, Uint8Array>()
}

function etagOf(file: SplitFile): string {
  return `"${file.sha256.slice(0, 32)}-gzip"`
}

/**
 * The response to a request for a file that is stored as parts.
 *
 * The body is never held in memory and never touched: each part's stream is piped into the
 * response as it arrives, one after the other. Between two streams of the runtime's own a pipe
 * is the runtime's work, not this script's, so the only code that runs here is one short loop
 * turn per part.
 *
 * `keepAlive` is the Worker's `waitUntil`: the piping outlives the function that started it.
 */
export async function splitResponse(request: SplitRequest, file: SplitFile, open: OpenPart, keepAlive?: (work: Promise<unknown>) => void): Promise<Response> {
  const headers = new Headers({
    'content-type': file.type,
    'content-encoding': file.encoding,
    'content-length': String(file.encodedSize),
    'cache-control': file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'etag': etagOf(file),
    'vary': 'Accept-Encoding',
    'accept-ranges': 'none',
    'x-content-type-options': 'nosniff'
  })

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed\n', { status: 405, headers: { 'allow': 'GET, HEAD', 'cache-control': 'no-store' } })
  }

  const known = request.headers.get('if-none-match')
  if (known && known.split(',').some(tag => tag.trim().replace(/^W\//, '') === etagOf(file))) {
    for (const name of ['content-type', 'content-encoding', 'content-length', 'accept-ranges']) headers.delete(name)
    return new Response(null, { status: 304, headers })
  }

  const init: EncodedResponseInit = { headers, encodeBody: 'manual' }
  if (request.method === 'HEAD') return new Response(null, init)

  // The first part is opened before anything is sent: if the parts are not there, that is an
  // error with a status of its own, not a body that stops short.
  const [first, ...rest] = file.parts
  if (!first) return new Response('The file has no parts.\n', { status: 500, headers: { 'cache-control': 'no-store' } })
  let body: ReadableStream<Uint8Array>
  try {
    body = await open(first.name)
  }
  catch {
    return new Response('A part of the file could not be read.\n', { status: 502, headers: { 'cache-control': 'no-store' } })
  }

  const { readable, writable } = joiner(file.encodedSize)
  const send = (async () => {
    try {
      await body.pipeTo(writable, { preventClose: true })
      for (const part of rest) await (await open(part.name)).pipeTo(writable, { preventClose: true })
      await writable.close()
    }
    catch (error) {
      // A part that fails midway, or a reader who left. The response ends short of its stated
      // length, which a browser treats as a failed download: it keeps nothing of it.
      await writable.abort(error).catch(() => {})
    }
  })()
  keepAlive?.(send)

  return new Response(readable, init)
}
