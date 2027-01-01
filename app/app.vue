<template>
  <!-- SuiteApp (base layer) is Nuxt UI's <UApp> plus the theme on <html>. -->
  <SuiteApp>
    <NuxtPage />
  </SuiteApp>
</template>

<script setup lang="ts">
// The page's title and description, and the card a messaging app shows for a link to it:
// useSuiteCard (base layer) writes the tags. One card, since the site is one page; its picture
// is drawn by scripts/make-og.mjs (`pnpm og`) and committed.
useSuiteCard({
  title: 'LightCraft · lightcraft.klonow.ski',
  description: 'LightCraft, the open-source photo library and raw developer, running entirely in your browser. An independently hosted instance: your photos are not uploaded, and there is no account.',
  image: '/og/home.png',
  alt: 'LightCraft: the open-source photo library and raw developer, running in your browser. Independently hosted on lightcraft.klonow.ski.'
})

useSeoMeta({ ogUrl: suiteUrl(SITE_ID) })
</script>
