import type { ShallowRef } from 'vue'

/**
 * Where the editor in the frame has got to.
 *
 * - `loading`: the page, its WebAssembly or its font is still on its way.
 * - `ready`: LightCraft is running.
 * - `failed`: LightCraft could not start: this browser cannot compile it, or has no WebGL2.
 * - `stopped`: LightCraft ran into an internal error and ended. It says so itself, over the whole
 *   frame, and that the library stored in this browser is kept.
 * - `elsewhere`: LightCraft is already open in another tab or window of this browser, and a
 *   library is one tab's at a time. It says so itself too.
 * - `missing`: the frame holds something that is not LightCraft: a 404, a network error page.
 *   Nothing inside the frame can explain that, so the page around it does.
 */
export type EditorState = 'loading' | 'ready' | 'failed' | 'stopped' | 'elsewhere' | 'missing'

interface Reading {
  state: EditorState
  /** Upstream's own words for a failure its page keeps out of sight: see `read`. */
  detail: string
}

/**
 * Watches LightCraft start inside a same-origin frame, without touching it.
 *
 * The release's page (public/editor/index.html) has three elements, and upstream's web shell
 * (apps/lightcraft-web/src/web.rs and safety.rs) moves them and adds a fourth:
 *
 *   #lightcraft_canvas    always there: what makes the document LightCraft's.
 *   #lightcraft_loading   "Loading LightCraft…" while the app is on its way; removed once it
 *                         runs. When the module cannot be fetched or compiled, the page's own
 *                         script replaces its text with "LightCraft failed to load: …".
 *   #lightcraft_status    a line for screen readers, one pixel large. When the app was compiled
 *                         and then could not start, the reason is written here and nowhere that
 *                         shows: the loading line stays as it was.
 *   #lightcraft_blocking  not there at first. Added over the whole frame when the app must not
 *                         go on: it is open in another tab already, or it has crashed.
 *
 * This only reads them. If a later release renames one, the worst case is a status that stays
 * on `loading` over an editor that works: nothing here stands between the reader and the app.
 */
export function useEditorFrame(frame: Readonly<ShallowRef<HTMLIFrameElement | null>>) {
  const state = ref<EditorState>('loading')
  const detail = ref('')
  let observer: MutationObserver | undefined

  function read(doc: Document): Reading {
    if (!doc.getElementById('lightcraft_canvas')) return { state: 'missing', detail: '' }

    // Two reasons share the one element, and only their words tell them apart. A release that
    // rewords the first would be read as the second here; the frame itself still says which.
    const blocking = doc.getElementById('lightcraft_blocking')
    if (blocking) return { state: /another tab/i.test(blocking.textContent ?? '') ? 'elsewhere' : 'stopped', detail: '' }

    const loading = doc.getElementById('lightcraft_loading')
    if (!loading) return { state: 'ready', detail: '' }
    // Said in the frame, where the reader can see it.
    if (/failed to load/i.test(loading.textContent ?? '')) return { state: 'failed', detail: '' }
    // Said only where it cannot be seen: the frame goes on showing "Loading" for ever, so the
    // page around it repeats upstream's words.
    const hidden = doc.getElementById('lightcraft_status')?.textContent?.trim() ?? ''
    if (/failed to start/i.test(hidden)) return { state: 'failed', detail: hidden }
    return { state: 'loading', detail: '' }
  }

  function settle(next: Reading) {
    detail.value = next.detail
    if (next.state === state.value) return
    const started = state.value === 'loading' && next.state === 'ready'
    state.value = next.state
    // Keyboard shortcuts belong to the editor from the first moment, not from the first click.
    // Only when nothing of the page's own has focus: a reader in the About dialog stays there.
    if (started && (!document.activeElement || document.activeElement === document.body)) {
      frame.value?.contentWindow?.focus()
    }
  }

  /**
   * Reads the frame as it is now, and keeps reading as LightCraft changes it. `loaded`: the
   * frame has just finished loading something, so what is there is the answer and not a page
   * still arriving.
   */
  function attach(loaded = false) {
    observer?.disconnect()
    const doc = frame.value?.contentDocument
    // No document to read: what the frame holds is another origin's. Its address is this site's
    // own, and the blank page a frame starts with can be read too, so that can only be the
    // browser's own error page (the network is down). Whether or not its `load` was seen: it may
    // have come and gone before this code ran.
    if (!doc) {
      settle({ state: 'missing', detail: '' })
      return
    }
    // The blank document a frame holds before its first page arrives, or a page half parsed.
    if (!doc.body || doc.location.href === 'about:blank' || (!loaded && doc.readyState === 'loading')) return

    settle(read(doc))
    if (state.value === 'missing') return

    // All four are children of <body>, and what changes in them is their text.
    observer = new MutationObserver(() => settle(read(doc)))
    observer.observe(doc.body, { childList: true, subtree: true, characterData: true })
  }

  /** Loads the editor again from the start: what RETRY does. */
  function reload() {
    observer?.disconnect()
    state.value = 'loading'
    detail.value = ''
    // Set again rather than reloaded in place: a browser's error page is another origin's, and
    // its `location` cannot be touched from here.
    frame.value?.setAttribute('src', EDITOR_PATH)
  }

  // The frame is in the server's HTML, so it starts loading before this code runs and its
  // `load` event may already have gone by: read it once now, and again whenever it loads.
  const onLoad = () => attach(true)
  onMounted(() => {
    frame.value?.addEventListener('load', onLoad)
    attach()
  })
  onBeforeUnmount(() => {
    frame.value?.removeEventListener('load', onLoad)
    observer?.disconnect()
  })

  return { state: readonly(state), detail: readonly(detail), reload }
}
