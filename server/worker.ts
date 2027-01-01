// The Worker's entry: the one under it (the base layer's, which wraps the Cloudflare preset's
// own), with one step before it.
//
// The step: a request for a file of the editor that is stored as parts is answered here, from
// the asset store, as one streamed response (server/utils/editorSplit.ts says what and why).
//
// A Nitro server route cannot do this. On Cloudflare, Nitro runs every route through an
// imitation of Node's request and response (node-mock-http) that collects the whole body in
// memory before making a Response of it: 23 MiB held by a Worker that has 128, and copied again
// with every chunk. It also makes that Response itself, so the one this needs, with
// `encodeBody: 'manual'`, would never be the one that is sent. Here the Response goes to the
// runtime as it is made.
//
// nuxt.config.ts puts this file in the entry's place for a Cloudflare build, and points
// `#lightcraft/inner-entry` at the entry it replaced. Everything else that entry exports and
// handles passes through as it is.
import worker from '#lightcraft/inner-entry'
import { EDITOR_PATH } from '../shared/utils/lightcraft'
import { SPLIT_DIR, SPLIT_MANIFEST, splitResponse } from './utils/editorSplit'
import type { OpenPart, SplitManifest } from './utils/editorSplit'

export * from '#lightcraft/inner-entry'

interface AssetStore {
  fetch: (input: Request | URL | string) => Promise<Response>
}

/** The manifest of this deployment, read once per isolate: a deploy replaces the Worker and its
 *  files together, so it cannot go stale. A failure to read it is not remembered. */
let manifest: Promise<SplitManifest | null> | undefined

function readManifest(assets: AssetStore, origin: string): Promise<SplitManifest | null> {
  manifest ??= assets.fetch(new URL(EDITOR_PATH + SPLIT_MANIFEST, origin))
    .then(async (response) => {
      // No manifest: a release with nothing over the limit. That is an answer, and is kept.
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`manifest: ${response.status}`)
      return await response.json() as SplitManifest
    })
    .catch(() => {
      manifest = undefined
      return null
    })
  return manifest
}

export default {
  ...worker,
  async fetch(request: Request, env: { ASSETS?: AssetStore }, context: { waitUntil: (work: Promise<unknown>) => void }): Promise<Response> {
    const url = new URL(request.url)
    const assets = env.ASSETS
    // Only a request under /editor/ that the asset store did not answer itself can be for one
    // of these files: everything else goes on without a lookup.
    if (assets && url.pathname.startsWith(EDITOR_PATH)) {
      const files = (await readManifest(assets, url.origin))?.files ?? {}
      const path = url.pathname.slice(EDITOR_PATH.length)
      const file = Object.hasOwn(files, path) ? files[path] : undefined
      if (file) {
        const open: OpenPart = async (name) => {
          const response = await assets.fetch(new URL(EDITOR_PATH + SPLIT_DIR + name, url.origin))
          // The parts are gzip already: one that came back encoded again would be sent as it is
          // and inflate to nonsense, so it is refused instead.
          if (!response.ok || !response.body || response.headers.get('content-encoding')) {
            throw new Error(`part ${name}: ${response.status}`)
          }
          return response.body
        }
        return splitResponse(request, file, open, work => context.waitUntil(work))
      }
    }
    return worker.fetch(request, env, context)
  }
}
