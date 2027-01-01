// `pnpm dev` only (nuxt.config.ts registers this for the dev server and for nothing else).
//
// In production the Worker's entry answers a request for a file of the editor that is stored as
// parts (server/worker.ts), from Cloudflare's asset store. The dev server has no Worker and no
// asset store; it has the same parts on disk, in public/editor/_split/, and Node streams them
// without holding them. The response itself is made by the same function either way.
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { SplitManifest } from '../utils/editorSplit'

export default defineEventHandler(async (event) => {
  const dir = join(process.cwd(), 'public', 'editor', SPLIT_DIR)
  let files: SplitManifest['files'] = {}
  try {
    files = (JSON.parse(await readFile(join(process.cwd(), 'public', 'editor', SPLIT_MANIFEST), 'utf8')) as SplitManifest).files
  }
  catch {
    // No manifest: nothing is stored as parts, and the request is for a file that is not there.
  }
  // The path is only ever a key into the manifest: the names that are opened are the manifest's.
  const path = getRouterParam(event, 'path') ?? ''
  const file = Object.hasOwn(files, path) ? files[path] : undefined
  if (!file) throw createError({ statusCode: 404, statusMessage: 'Not Found' })

  return splitResponse(
    { method: event.method, headers: event.headers },
    file,
    async name => Readable.toWeb(createReadStream(join(dir, name))) as ReadableStream<Uint8Array>
  )
})
