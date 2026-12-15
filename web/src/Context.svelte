<script lang="ts">
  import { contextPage, pageSize } from "./engine";

  let { input, preceding = false }: { input: Blob; preceding?: boolean } = $props();
  const pages = $derived(Math.ceil(input.size / pageSize));
  let page = $derived(preceding ? pages - 1 : 0);
  const content = $derived(input.size ? contextPage(input, page) : "");
</script>

{#if input.size}
  <div class="shared-context">
    {#if pages > 1}
      <div class="page-actions" role="group" aria-label={preceding ? "変更より前の共通部分" : "共通部分"}>
        <button class="compact" disabled={page === 0} onclick={() => page--}>前のページ</button>
        <span aria-live="polite">{page + 1} / {pages}</span>
        <button class="compact" disabled={page + 1 >= pages} onclick={() => page++}>次のページ</button>
      </div>
    {/if}
    {#await content}
      <p class="empty">読み込み中…</p>
    {:then text}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable text needs keyboard access in Safari.) -->
      <pre role="region" aria-label="変更のない行" tabindex="0">{text}</pre>
    {:catch}
      <p class="empty" role="alert">共通部分を読み取れませんでした。</p>
    {/await}
  </div>
{/if}
