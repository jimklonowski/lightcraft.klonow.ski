// Where LightCraft comes from, and where this site keeps it. The version is not here: it is the
// pin in lightcraft.lock.json, which nuxt.config.ts passes to the page as runtime config.

/** This site's subdomain: lightcraft.klonow.ski. The product's name under the suite's own
 *  domain: the address says what runs here, and the page says who makes it and that this site is
 *  not theirs. */
export const SITE_ID = 'lightcraft'

/** The editor's address on this site: upstream's release, unpacked into public/editor/. The
 *  trailing slash matters: the release's page asks for every file relative to its own address. */
export const EDITOR_PATH = '/editor/'

export const LIGHTCRAFT_REPO = 'https://github.com/storytold/lightcraft'
export const LIGHTCRAFT_SITE = 'https://getartcraft.com/apps/lightcraft'
export const LIGHTCRAFT_ISSUES = `${LIGHTCRAFT_REPO}/issues`

/** `v0.24.0` → the release's page on GitHub, with its notes. */
export function lightcraftReleaseUrl(tag: string): string {
  return `${LIGHTCRAFT_REPO}/releases/tag/${tag}`
}

/** The notices that ship inside the release and are served with it, as upstream wrote them.
 *  `NOTICE` names the rest: the license text of each bundled font, in a file beside it. */
export const LIGHTCRAFT_NOTICES = [
  { label: 'MIT License', href: `${EDITOR_PATH}LICENSE-MIT` },
  { label: 'Apache License 2.0', href: `${EDITOR_PATH}LICENSE-APACHE` },
  { label: 'Notice', href: `${EDITOR_PATH}NOTICE` }
] as const
