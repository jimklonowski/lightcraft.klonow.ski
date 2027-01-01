<template>
  <UModal
    v-model:open="open"
    title="About this site"
    description="An independently hosted instance of LightCraft."
    :ui="{ content: 'sm:max-w-xl', body: 'space-y-5' }"
  >
    <template #body>
      <section>
        <TuiHeader
          label="LightCraft"
          as="h3"
          fill
        >
          <a
            :href="lightcraftReleaseUrl(lightcraft.tag)"
            target="_blank"
            rel="noopener"
            class="tui-chip tui-chip-fill"
            :title="`Release notes for ${lightcraft.tag}`"
          >{{ lightcraft.version }}</a>
        </TuiHeader>
        <p class="mt-2 text-small text-body">
          The editor on this page is LightCraft {{ lightcraft.version }}, the open-source photo
          library and raw developer made by the ArtCraft team and the LightCraft contributors. It
          is their official web build, released {{ released }} and served here unchanged.
        </p>
        <ul class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-small">
          <li
            v-for="link in LINKS"
            :key="link.href"
          >
            <a
              :href="link.href"
              target="_blank"
              rel="noopener"
              class="text-accent underline decoration-line-accent underline-offset-4 hover:text-accent-hover"
            >{{ link.label }}</a>
          </li>
          <!-- In this tab, not a new one: LightCraft opens its library in one tab at a time, and
               a second would only say that the first has it. -->
          <li>
            <a
              :href="EDITOR_PATH"
              class="text-accent underline decoration-line-accent underline-offset-4 hover:text-accent-hover"
            >Open the editor by itself</a>
          </li>
        </ul>
      </section>

      <section>
        <TuiHeader
          label="Your library"
          as="h3"
          fill
        />
        <p class="mt-2 text-small text-body">
          LightCraft keeps a library: its catalog, your edits, and a copy of every photo you
          import. Here the library is in this browser's own storage for this site, and nowhere
          else. A browser can clear that storage, when you clear its site data, in a private
          window, or when the device runs short of room, and the library goes with it. That is why
          its makers call the browser version experimental. Keep your original photos somewhere
          else, and use File ▸ Back Up Library… in LightCraft to download a copy of the library.
          It opens in one tab at a time.
        </p>
      </section>

      <section>
        <TuiHeader
          label="This site"
          as="h3"
          fill
        />
        <p class="mt-2 text-small text-body">
          {{ host }} is run by Jim Klonowski, independently. It is not operated, sponsored or
          endorsed by the ArtCraft team, and it is not an official LightCraft or ArtCraft site.
          Problems with the editor itself belong
          <a
            :href="LIGHTCRAFT_ISSUES"
            target="_blank"
            rel="noopener"
            class="text-accent underline decoration-line-accent underline-offset-4 hover:text-accent-hover"
          >upstream</a>; a problem with this site does not.
        </p>
      </section>

      <section>
        <TuiHeader
          label="Privacy"
          as="h3"
          fill
        />
        <p class="mt-2 text-small text-body">
          Everything happens in this browser. A photo you import is read from your device, kept
          in this browser's storage, developed in this tab, and exported by an ordinary download:
          it is never sent to this site, which has nowhere to receive it. There is no account, and
          this page loads no advertising, analytics or tracking scripts. LightCraft's links to
          ArtCraft's site, GitHub and Discord open only when you choose them.
        </p>
      </section>

      <section>
        <TuiHeader
          label="License"
          as="h3"
          fill
        />
        <p class="mt-2 text-small text-body">
          LightCraft is Copyright © 2026 ArtCraft Team and the LightCraft contributors, licensed
          under the MIT License or the Apache License, Version 2.0, at your option. It bundles
          third-party fonts, data and code under their own licenses; one part of it, named in the
          notice, is under the Apache License only. The notices ship with the editor, as upstream
          wrote them, and each font's license is in a file beside them that the notice names:
        </p>
        <ul class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-small">
          <li
            v-for="notice in LIGHTCRAFT_NOTICES"
            :key="notice.href"
          >
            <a
              :href="notice.href"
              target="_blank"
              class="text-accent underline decoration-line-accent underline-offset-4 hover:text-accent-hover"
            >{{ notice.label }}</a>
          </li>
        </ul>
        <p class="mt-3 text-meta text-muted">
          The ArtCraft name, wordmark and logos are trademarks of the ArtCraft Team, used here
          only to say who makes LightCraft. Adobe and Lightroom are trademarks or registered
          trademarks of Adobe Inc. This site is not affiliated with, sponsored by or endorsed by
          the ArtCraft Team or Adobe Inc.
        </p>
      </section>
    </template>
  </UModal>
</template>

<script setup lang="ts">
// What this site is, whose software it runs, and under what terms: the one place the page says
// so, since the editor fills everything else. The words about ArtCraft's marks follow upstream's
// own (its NOTICE and docs/brand/LICENSE-brand.txt): plain text, no ArtCraft marks. The line
// about Adobe is this site's own: LightCraft's README carries no such disclaimer to repeat.
const open = defineModel<boolean>('open', { default: false })

const { lightcraft } = useRuntimeConfig().public
const host = suiteHost(SITE_ID)

// The release's date in UTC, so the server and the browser write the same day.
const released = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })
  .format(new Date(lightcraft.publishedAt))

const LINKS = [
  { label: 'Source on GitHub', href: LIGHTCRAFT_REPO },
  { label: 'Release notes', href: lightcraftReleaseUrl(lightcraft.tag) },
  { label: 'getartcraft.com', href: LIGHTCRAFT_SITE }
]
</script>
