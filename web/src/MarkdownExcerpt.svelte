<script lang="ts">
  import { markdownExcerpt } from "./markdown";
  import type { MarkdownNode } from "./markdown";

  let { text }: { text: string } = $props();
  const nodes = $derived(markdownExcerpt(text));
</script>

{#snippet format(items: MarkdownNode[])}
  {#each items as item}
    {#if "text" in item}
      {item.text}
    {:else if item.tag === "br"}
      <br />
    {:else if item.tag === "hr"}
      <hr />
    {:else}
      <svelte:element this={item.tag} start={item.start}>{@render format(item.children)}</svelte:element>
    {/if}
  {/each}
{/snippet}

<div class="markdown-excerpt">{@render format(nodes)}</div>

<style>
  .markdown-excerpt { min-width: 0; overflow-wrap: anywhere; }
  .markdown-excerpt :global(:where(p, h4, blockquote, ul, ol, pre)) { margin-block: 0 0.55em; }
  .markdown-excerpt :global(:last-child) { margin-bottom: 0; }
  .markdown-excerpt :global(blockquote) { padding-inline-start: 0.6em; border-inline-start: 2px solid currentColor; }
  .markdown-excerpt :global(ol), .markdown-excerpt :global(ul) { padding-inline-start: 1.4em; }
</style>
