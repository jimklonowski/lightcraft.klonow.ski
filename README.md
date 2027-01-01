# lightcraft.klonow.ski

[LightCraft](https://github.com/storytold/lightcraft), the open-source photo library and raw
developer by the ArtCraft team, hosted for the browser. This is an independently hosted
instance: it serves upstream's official web build unchanged, inside a thin page of this suite's
own. It is not operated, sponsored or endorsed by the ArtCraft team.

Everything a visitor does happens in their own browser. The photos they import are kept in that
browser's storage and nowhere else: there is no upload, no account, no server-side storage and no
database. Upstream calls its browser version experimental for that reason (see "The library").

## How it is put together

| Part | Where | What it is |
| --- | --- | --- |
| The editor | `public/editor/` (not in git) | LightCraft's web release: a Rust program compiled to WebAssembly, with its page, loader, render worker and Chinese font. Unpacked from upstream's zip, never edited |
| The pin | `lightcraft.lock.json` | The release's version, the zip's SHA-256, and the SHA-256 and size of every file that is installed |
| The installer | `scripts/lightcraft.mjs`, `scripts/lib/release.mjs` | Downloads, verifies and unpacks a release; restores `public/editor/` from the pin |
| The page | `app/` | One page: a slim bar and a full-window same-origin `<iframe src="/editor/">` |
| The headers | `public/_headers` | Content types for the notices, in Cloudflare's format, and the reason nothing there is cached for good |
| The large file | `server/worker.ts`, `server/utils/editorSplit.ts`, `server/dev/editorSplit.ts` | Sends the editor's WebAssembly, which is stored as parts, as the one file the editor asks for (see "The large file") |
| The shell | [`@klonowski/base`](https://github.com/jimklonowski/base.klonow.ski) | Theme, fonts, Nuxt UI setup, the Workers preset, lint rules |

The page does not reach into the editor. `app/composables/useEditorFrame.ts` only reads four
elements of upstream's page (`#lightcraft_canvas`, `#lightcraft_loading`, `#lightcraft_status`
and, when upstream adds it, `#lightcraft_blocking`) to show a status in the bar, and a panel in
the two cases where the frame shows nothing of use. It does not use upstream's `?host=parent`
bridge: exports and backups go to the reader as downloads, not to this page. `/editor/` also
works by itself, without the page around it.

What the bar can say, and from what:

| Status | When |
| --- | --- |
| Loading | The loading line is there and says nothing of a failure. The bar adds about how much a first visit downloads |
| Ready | The canvas is there and the loading line is gone |
| Could not start | Upstream's page wrote "failed to load" into the loading line (the module could not be fetched or compiled), or the app wrote "failed to start" into the status line, which is one pixel large and meant for screen readers. In the second case the frame goes on showing "Loading LightCraft…", so the page covers it with a panel that repeats upstream's words. A browser without WebGL2 ends up there |
| Stopped | Upstream covered the frame with its message for an internal error. It says the stored library is kept |
| Open in another tab | Upstream covered the frame with its message that LightCraft is already open in another tab or window. A library is one tab's at a time |
| Not loaded | The frame holds no LightCraft page at all: a 404, an error page, no connection. The page covers it with a panel |

"Stopped" and "Open in another tab" share one element upstream, and only its words tell them
apart (`another tab`). If a release rewords that message the bar will say "Stopped" for it; the
frame itself still says which.

The bar can be put away (the chevron at its right); a small tab at the top edge brings it back.
The choice is kept in a cookie so the server renders the page the way it was left.

## Commands

| Command | Does |
| --- | --- |
| `pnpm install` | Installs dependencies, the base layer included, then runs `nuxt prepare` |
| `pnpm dev` | Restores the pinned editor if needed, then the dev server on http://localhost:3000 |
| `pnpm check` | Lint, typecheck and tests |
| `pnpm build` | Restores and verifies the pinned editor, then builds for Cloudflare Workers |
| `pnpm preview` | Builds, then runs the Worker locally with wrangler (http://localhost:8787) |
| `pnpm og` | Redraws the link-preview picture, `public/og/home.png` |
| `pnpm update:lightcraft` | Installs the latest stable LightCraft web release and pins it |
| `pnpm verify:lightcraft` | Checks every file in `public/editor/` against the pin |
| `pnpm deploy` | Checks, builds and deploys |

Node 22.22+ or 24.15+ and pnpm, as `package.json` says. `.env.example` lists the optional
variables for a custom dev hostname with TLS.

## Updating LightCraft

```sh
pnpm update:lightcraft            # the latest stable release
pnpm update:lightcraft 0.24.0     # a specific one (or v0.24.0)
pnpm update:lightcraft --dry-run  # download and check it, change nothing
```

The script:

1. Finds the release on GitHub. Only stable releases: nightlies and drafts are refused.
2. Downloads `lightcraft-web-<version>.zip` and compares its SHA-256 with the release's
   `SHA256SUMS.txt`, and with the digest GitHub records for the file. They must all agree, or
   nothing is installed. (A release with no published checksum is refused unless
   `--allow-unverified` is passed.)
3. Checks that the release can be hosted here, before touching anything:
   - its page asks for every file by relative URL (its imports and its `fetch` calls included),
     so it runs under `/editor/`;
   - a file over 25 MiB, Cloudflare's limit for one static asset, is one this site can store
     as parts: a `.wasm`. Any other file over the limit stops the install;
   - the release fits in Cloudflare's count of files for one deployment;
   - the loader, the WebAssembly, the render worker and the license files the About dialog
     links to are there.
4. Replaces `public/editor/` and rewrites `lightcraft.lock.json`.

Then: `pnpm check`, `pnpm preview`, import a photo, change it, export it, and commit
`lightcraft.lock.json`. That one file is the whole update: `public/editor/` is gitignored, and
`pnpm dev`, `pnpm build` and CI rebuild it from the pin, refusing a download whose SHA-256 is
not the pinned one.

Not installed from the zip:

- `_headers` and `.htaccess`, upstream's sample server configuration for other hosts;
- the compressed copy the release ships of every file (`*.gz`, `*.br`, 65 MB of them), made for
  servers that send such a copy in a file's place. Cloudflare does not: it compresses what it
  sends by itself. A `.gz` or `.br` is left out only when the file it is a copy of is in the
  release too.

Everything else is as shipped.

The release's `SHA256SUMS.txt.asc` (a PGP signature) is not checked, by the script or by hand.
The release carries its own public key (`release-signing-key.asc`), and a key that ships beside
the files it signs proves little by itself. The checksum is what the installer relies on: it
guards against a damaged or swapped download, not against a compromised upstream release.

## The large file

LightCraft's WebAssembly is one file, `lightcraft_web_bg.wasm`: 60.6 MiB in release 0.24.0.
Cloudflare stores no static file over 25 MiB. (Upstream's hosting guide still says "about
13 MB"; the file has grown since that was written.)

**The editor's bytes are unchanged. Only their storage is split.**

- **At install time** the installer gzips the file once (22.7 MiB) and cuts the gzip stream into
  parts of at most 20 MiB: `public/editor/_split/lightcraft_web_bg.wasm.gz.part-000` and
  `part-001`, with `public/editor/_split/manifest.json` listing them, their sizes, and the
  original file's size and SHA-256. The original file is not kept in `public/editor/`.
- **When the editor asks for the file** by its own name, the Worker answers: it reads the parts
  from the asset store (the `ASSETS` binding) and sends them in order as one response, with
  `Content-Type: application/wasm`, `Content-Encoding: gzip` and the gzip stream's
  `Content-Length`. The browser inflates it as it does any compressed response, and what the
  page receives is the file upstream published, byte for byte.
- **The name has no content hash**, and is the same in every release. So the response is
  `Cache-Control: no-cache` with an `ETag` made from the file's SHA-256: a browser keeps the
  file, asks each time whether it is still the one, and gets a 304 with no body until a new
  release is deployed. (If a later release hashes the name, the installer notices and the
  Worker sends that file as `immutable` by itself.)
- **Upstream's `index.html` and loader are untouched** and do not know: they ask for one file
  and get it.
- **The pin is of the original file.** `lightcraft.lock.json` holds the `.wasm`'s own SHA-256
  and size. `pnpm verify:lightcraft` (and every `pnpm dev` and `pnpm build`) joins the parts,
  inflates them and compares the result with the pin.

How the Worker does it, and why it is where it is:

- **It streams.** Each part's body is piped into the response as it arrives
  (`server/utils/editorSplit.ts`); nothing is collected.
- **It does not compress.** The response is made with `encodeBody: 'manual'`, the Workers
  option for a body that is already encoded, so the runtime passes the gzip through instead of
  compressing it again.
- **It is in the Worker's entry, not a Nitro route.** On Cloudflare, Nitro 2 runs every server
  route through an imitation of Node's response that collects the whole body in memory and
  then builds the `Response` itself, and the `encodeBody` option is lost. So `server/worker.ts`
  wraps the Worker's entry (the base layer's, which wraps the preset's) and answers this one
  request before Nitro is reached; `nuxt.config.ts` puts it in place for a Cloudflare build.
  Every other request passes through as before.
- **`pnpm dev` has no asset store**, so a dev-only Nitro handler (`server/dev/editorSplit.ts`)
  makes the same response from the parts on disk. Both call the same function.

The parts are static files too, so `/editor/_split/…` can be fetched directly. Nothing asks for
them that way, and they hold nothing that is not public. The manifest beside them also carries
`firstVisitBytes`, which the bar prints while the editor loads.

Checked under `wrangler dev` against release 0.24.0: the response for the `.wasm` inflates to
63,491,691 bytes with the pinned SHA-256; a request with its `ETag` in `If-None-Match` gets a
304; and Chrome compiles and starts the editor from it. The dev server's handler gives the same
bytes and headers.

### To check on the first real deploy

`wrangler dev` runs the same runtime but not Cloudflare's network or its limits. These were not
proven locally and need one look after the first deploy:

1. **CPU time.** The Free plan allows 10 ms of CPU per request. Time spent waiting on the
   asset store and the client does not count, and a Worker that passes bodies along without
   reading them is the cheap case in Cloudflare's own words. VectorCraft's site does the same
   with a file more than three times this size. Load the editor with an empty cache, then look at the
   Worker's CPU time for the `.wasm` request (Workers → the Worker → Observability).
2. **Subrequests.** Two reads from the asset store per download, plus one for the manifest in
   a new isolate, against a limit of 50 on Free.
3. **The encoding at the edge.** Check the response headers in a browser: `content-encoding`
   should be `gzip` (Cloudflare may re-encode, which is harmless) and the editor should start.
4. **The cache.** A second visit should ask for the `.wasm` again and get a 304.
5. **The font.** `lightcraft_zh_hans.otf` is 15.7 MiB and an ordinary static file. It should
   arrive compressed (`content-encoding` set by Cloudflare), at around 14 MB or less.

## The library

The desktop LightCraft keeps its library in a folder. The browser version keeps it in the
browser's storage for this site's origin: the catalog and preferences, a copy of every imported
photo, and the thumbnails, in the Origin Private File System (IndexedDB where that cannot be
written). A new library starts with upstream's generated demo photos.

- **Nothing of it is on this site's server**, and nothing here could receive it.
- **A browser can clear it**: when the reader clears site data, in a private window, or under
  storage pressure when persistent storage was not granted. Upstream's hosting guide asks hosts
  to tell their readers to keep their original photos elsewhere and to use **File ▸ Back Up
  Library…**. LightCraft says so itself in a notice each time it starts, and the About dialog
  here says it under "Your library".
- **One tab at a time.** The editor holds a Web Lock; a second tab or window of this site shows
  "LightCraft is already open in another tab" and the bar says so. That is why the About
  dialog's "Open the editor by itself" link opens in the same tab and not a new one.
- **It belongs to the origin.** Moving the site to another address starts with an empty library
  there; readers carry theirs over with Back Up Library and Restore Library from Backup.
- `/editor/?reset` deletes the stored library (it asks first), `/editor/?store=memory` keeps
  nothing, `/editor/?workers=0` renders on the main thread. They are upstream's, and work here.

## Hosting notes

From upstream's hosting guide (`public/editor/HOSTING.md` after an install) and what was
checked against release 0.24.0:

- **Any path works.** Every URL in the release's page is relative, so it runs from `/editor/`
  as it is. The trailing slash matters; Cloudflare and the dev server both redirect `/editor`
  to `/editor/`.
- **No cross-origin isolation.** LightCraft does not use `SharedArrayBuffer`: its render
  workers each run their own copy of the module. So there are no `Cross-Origin-Opener-Policy`
  or `Cross-Origin-Embedder-Policy` headers, and none are needed. The guide says a later
  threaded build will need them.
- **Content types.** Cloudflare serves `.wasm` as `application/wasm`, `.js` as
  `text/javascript` and `.otf` as `font/otf`. The notices without a file extension
  (`LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE`) are given `text/plain` in `public/_headers`, so
  the About dialog's links open them to be read.
- **Caching.** The guide is firm: the file names do not change between versions, so nothing may
  be `immutable`, or an upgrade would leave a browser with an old module, or old glue beside a
  new module. `public/_headers` sets no cache rule at all, which leaves Cloudflare's default,
  `max-age=0, must-revalidate`, on every static file, and the Worker sends `no-cache` for the
  `.wasm`. A test fails if an `immutable` rule for `/editor/` is ever added. Nuxt's own hashed
  files get their rules from the build, appended to the same file.
- **Compression.** The guide asks for it on `.wasm`, `.js` and `.html`. Cloudflare compresses
  static files on the way; the `.wasm` is sent as the gzip it is stored as.
- **No Content Security Policy** is sent by this site.
- **The frame.** Same origin and not sandboxed, so the editor has its storage, its downloads
  and the file picker; `allow="fullscreen; clipboard-read; clipboard-write"` as the guide asks.

## Browser notes

- **WebGL2 is required**: the interface is drawn with it, and photos are rendered on the CPU
  in Web Workers. Without it the page says "LightCraft could not start" and why.
- **HTTPS.** The library's storage, module workers and the clipboard need a secure context:
  `https://` or `http://localhost`.
- **The first visit is a large download**, about 37 MB: 24 MB for the WebAssembly, and a 16 MB
  Simplified Chinese font that upstream's page fetches before it starts, whatever the language
  (about 14 MB as it travels). The bar says so while it loads. After that both come from the
  browser's cache, revalidated with a 304.
- **Small screens.** LightCraft is a desktop app. It runs at phone width, and the page says
  once that it wants more room.

## Privacy and network requests

Measured in headless Chrome against the production build under `wrangler dev`, with Chrome's
own network log recording every request (frames and workers included), through starting the
editor with an empty profile and opening its Map view: every request went to this site's own
origin. Nothing else was contacted. Importing and exporting a photo were not part of that run.

- **The editor's files**, once, then from the browser's cache: the page, the loader, one
  snippet, the `.wasm`, the font and the render worker.
- **No telemetry.** Upstream says so ("no account, no cloud, no telemetry"), and the start-up
  log above agrees.
- **Other hosts named in the build.** The strings in the `.wasm` were searched for addresses.
  Besides XML namespaces and license and documentation URLs, it names:
  - getartcraft.com, github.com/storytold and discord.gg/artcraft: links in its menus, opened
    only when chosen;
  - map tile servers (OpenStreetMap, OpenTopoMap, Esri). The browser build does not fetch
    tiles: upstream's `docs/map.md` says sessions the host has not put online, "the web
    build" among them, never do, and the Map view here reads "Map tiles can't load in this
    build", with no request made;
  - download addresses for optional extras of the desktop app (face detection and recognition
    models on GitHub and Hugging Face, place names from GeoNames) and sample raw files on
    raw.pixls.us. None was requested in the run above. Whether the browser build can be made
    to fetch any of them from its menus was not tested: check before writing "never" anywhere.
- **Photos stay in the browser.** Import reads a file from the device into the browser's
  storage; Export and Back Up Library are downloads made in the page. There is no server route
  that could receive one: the Worker renders one page and sends one file.
- **Storage.** The library, as above. The page sets cookies of its own: `suite-mode` and
  `suite-scale` (the suite's dark/paper and text size, shared across klonow.ski),
  `nuxt-color-mode` (Nuxt UI's record of the same choice) and `lightcraft-bar` (whether the
  bar is shown), and one `localStorage` key once the small-screen note has been shown.
- **This site's own.** No advertising, no analytics, no tracking scripts; the base layer
  configures none. Fonts and icons are bundled at build time. Cloudflare sees ordinary requests
  for the page and the files, as any host does (`observability` in `wrangler.jsonc` keeps the
  Worker's logs).

## Licensing and branding

LightCraft is Copyright (c) 2026 ArtCraft Team and the LightCraft contributors, dual-licensed
under MIT or Apache 2.0; its `NOTICE` says one part of it (`crates/segment`, ported from
Apache-licensed code) is under Apache 2.0 only. `LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE` and
the license text of each bundled font (`OFL-*.txt`) ship in the release and are served with it
under `/editor/`; the About dialog links to the first three, and `NOTICE` names the rest.
Nothing in the release is modified, so none of those notices needs amending. Storing one file
in parts does not change it: what is sent is the published file.

The ArtCraft name, wordmark and logos are trademarks, under a separate brand license
(`docs/brand/LICENSE-brand.txt` upstream) that is not open source. What this site does about it:

- It serves the **official build, unmodified**. The brand license asks for the marks to be
  removed from modified versions; this is not one. If the editor is ever patched or rebuilt
  here, its ArtCraft marks have to go and it can no longer be presented as ArtCraft's.
- The page around the editor uses **no ArtCraft logo and no LightCraft app icon**. It names
  LightCraft and the ArtCraft team in plain text, to say whose software this is. The favicon,
  the portal's logo and the link-preview picture are this site's own drawing (a histogram over
  a slider), and none shows a screenshot of the editor.
- The site's **address is the product's name under this suite's own domain**
  (`lightcraft.klonow.ski`): it says what runs here, and `klonow.ski` says whose site it is.
  It does not use the ArtCraft name, which the brand license keeps out of any other domain.
  That license does not list LightCraft among its marks, but the product's name may still be
  the ArtCraft Team's to control: this is the point to revisit if they ask.
- The About dialog says the site is **independently hosted** and not affiliated with,
  sponsored by or endorsed by the ArtCraft Team or Adobe Inc. The words about Adobe are this
  site's own: LightCraft's README carries no such disclaimer to repeat.

Keep those four true when changing the page.

This repository's own code (the page, the installer, the Worker) is separate from LightCraft
and is not covered by its license.

## Link preview

A link to the site shows a card: the title, a line of description and a 1200 by 630 picture.
`app/app.vue` sets the tags with the layer's `useSuiteCard()`; `scripts/make-og.mjs` draws the
picture with `@klonowski/base/card` (the suite's frame, the site's mark, the words) and writes
`public/og/home.png`, which is committed. Run `pnpm og` after changing the script or the words,
and after a release of the base layer that changes the lime accent: the picture is a file and
does not follow the theme by itself. `fontkit` and `sharp` are dev dependencies for this script
only.

## Deploying

A Cloudflare Worker with static assets (`wrangler.jsonc`): the Worker renders the one page and
sends the one large file, and Cloudflare serves everything else under `/editor/` itself without
running it. The only binding is `ASSETS`, the deployment's own files. No KV, R2, D1 or anything
else.

```sh
pnpm deploy   # check, build, wrangler deploy
```

The first deploy creates the Worker `lightcraft-klonow-ski`; attach the custom domain
`lightcraft.klonow.ski` to it in the dashboard, as the other apps have theirs. `workers_dev` and
`preview_urls` are off, so the site exists on that domain only. `compatibility_date` in
`wrangler.jsonc` and `compatibilityDate` in `nuxt.config.ts` are kept equal. Then go through
"To check on the first real deploy" above.

To check a build before deploying: `pnpm preview`, open http://localhost:8787, import a photo,
change it, export it. `pnpm exec wrangler deploy --dry-run` builds the upload without sending
it.

The portal lists the app: `shared/utils/suiteApps.ts` and `public/logos/lightcraft.svg` in
[portal.klonow.ski](https://github.com/jimklonowski/portal.klonow.ski).

## The base layer

The theme, fonts, Nuxt UI setup, Workers preset, lint rules and the shared components
(`SuiteApp`, `SuiteSwitcher`, `SuiteWordmark`, `SuiteModeToggle`, `TuiHeader`) come from
`@klonowski/base`, installed from GitHub at the tag in `package.json`. The app's accent is
`lime` (`app/app.config.ts`), which needs a release of the layer that has it. To take a new
release of the layer, change the tag and run `pnpm install`; keep the `overrides` in
`pnpm-workspace.yaml` in step with the layer's.

The suite's full header (`SuiteHeader`) is not used: it is three times as tall as this page's
bar and built around a search field, and the editor needs the room. `app/components/ShellBar.vue`
sets the same pieces in one low row.
