// lightcraft.klonow.ski: LightCraft, the open-source photo library and raw developer, hosted for
// the browser.
//
// The editor is upstream's own WebAssembly build, unpacked into public/editor/ by
// scripts/lightcraft.mjs and served as static files; this app is only the page around it.
// Everything shared with the rest of the suite (modules, theme, fonts, icons, the Cloudflare
// preset, the dev server's host and TLS, lint style) comes from the base layer, the
// @klonowski/base package (github.com/jimklonowski/base.klonow.ski); this file holds only what
// is this app's own.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import lock from './lightcraft.lock.json'

/**
 * About what a first visit downloads, in bytes: the editor's own files as they travel, which the
 * installer worked out when it unpacked them (scripts/lib/release.mjs, `firstVisitBytes`). Read
 * from the installed release, which `pnpm dev` and `pnpm build` put in place before this file is
 * read; 0 when it is not there yet (a fresh clone during `pnpm install`), and the page then says
 * nothing about size.
 */
function firstVisitBytes(): number {
  try {
    const manifest = JSON.parse(readFileSync(new URL('./public/editor/_split/manifest.json', import.meta.url), 'utf8')) as { firstVisitBytes?: number }
    return manifest.firstVisitBytes ?? 0
  }
  catch {
    return 0
  }
}

export default defineNuxtConfig({
  extends: ['@klonowski/base'],

  modules: [
    // A Cloudflare build gets server/worker.ts as the Worker's entry, in place of the one it
    // wraps (the layer's, which wraps the preset's): the one file of the editor that is stored
    // as parts has to be answered before Nitro is reached (that file says why). A module, not a
    // `hooks` entry: the layer has a `nitro:init` hook of its own, and a second one here would
    // replace it rather than join it. Not in dev, where there is no Worker.
    function workerEntry(_options, nuxt) {
      nuxt.hook('nitro:init', (nitro) => {
        const { dev, static: isStatic, preset, entry } = nitro.options
        if (dev || isStatic || !entry || !preset.startsWith('cloudflare')) return
        nitro.options.alias['#lightcraft/inner-entry'] = entry
        nitro.options.entry = fileURLToPath(new URL('./server/worker.ts', import.meta.url))
      })
    }
  ],

  // The dev server's stand-in for that step: the same response, from the parts on disk.
  $development: {
    nitro: {
      handlers: [{ route: '/editor/**:path', handler: '~~/server/dev/editorSplit.ts' }]
    }
  },

  devtools: { enabled: true },

  app: {
    head: {
      link: [{ rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }]
    }
  },

  // Tailwind, Nuxt UI, then the layer's theme (see the file).
  css: ['~/assets/css/main.css'],

  runtimeConfig: {
    public: {
      /** The LightCraft release in public/editor/, from the pin (lightcraft.lock.json). Only
       *  these fields reach the page: the bar and the About dialog print them. */
      lightcraft: {
        version: lock.version,
        tag: lock.tag,
        publishedAt: lock.publishedAt,
        downloadBytes: firstVisitBytes()
      }
    }
  },

  // Kept equal to wrangler.jsonc compatibility_date.
  compatibilityDate: '2026-10-01'

  // The headers of the editor's files are not route rules here: Cloudflare answers a static file
  // without running the Worker, from public/_headers, which also says why each rule is there.
  // Nitro adds its own rules (the build's hashed files) after ours when it writes the output.
})
