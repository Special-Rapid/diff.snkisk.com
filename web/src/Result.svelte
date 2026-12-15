<script lang="ts">
  import Context from "./Context.svelte";
  import { wordDiff } from "./words";
  import { contextRanges, changedBlocks, download, exportDifference, mergeBlock, preview, selectedRanges } from "./engine";
  import type { Comparison, Revision } from "./engine";

  let { result }: { result: Comparison } = $props();
  let active = $state(0);
  let choices = $state<Record<number, Revision>>({});
  let loading = $state(false);
  let snippets = $state<(Awaited<ReturnType<typeof preview>> & { revision: Revision })[]>([]);
  let previewError = $state(false);
  let showMarkdown = $state(false);
  let markdownModule = $state<Awaited<ReturnType<typeof loadMarkdown>>>();
  let markdownError = $state(false);

  const loadMarkdown = () => import("./MarkdownExcerpt.svelte");

  async function toggleMarkdown() {
    showMarkdown = !showMarkdown;
    if (!showMarkdown || markdownModule) return;
    markdownError = false;
    try {
      markdownModule = await loadMarkdown();
    } catch {
      markdownError = true;
    }
  }

  const edits = $derived(changedBlocks(result));
  let omit = $state(true);
  let words = $state(true);
  const context = $derived(omit ? undefined : contextRanges(result, edits, active));
  const formatted = $derived(showMarkdown && !!markdownModule);
  const highlights = $derived(words && !formatted ? wordDiff(snippets) : undefined);
  const index = $derived(edits[active]);
  const revisions = $derived<Revision[]>(result.mode === 2 ? ["left", "right"] : ["base", "left", "right"]);
  const conflictCount = $derived.by(() => {
    if (result.mode === 2) return 0;
    let count = 0;
    for (let offset = 6; offset < result.ranges.length; offset += 7) {
      if (result.ranges[offset] === 4) count += 1;
    }
    return count;
  });
  const unresolved = $derived(conflictCount - Object.keys(choices).length);
  const conflict = $derived(result.mode === 3 && index !== undefined && mergeBlock(result.ranges, index).kind === 4);
  const labels = { base: "基準", left: "左", right: "右" };

  $effect(() => {
    if (index === undefined) return;
    const ranges = selectedRanges(result, index);
    let current = true;
    loading = true;
    previewError = false;
    Promise.all(revisions.map(async (revision) => ({ revision, ...await preview(result.inputs[revision], ranges[revision]) }))).then(
      (value) => { if (current) { snippets = value; loading = false; } },
      () => { if (current) { previewError = true; loading = false; } },
    );
    return () => { current = false; };
  });

  function save() {
    if (result.mode === 2) {
      download(exportDifference(result.ranges), "diff.json");
      return;
    }
    if (unresolved !== 0) return;
    const parts: Blob[] = [];
    for (let blockIndex = 0; blockIndex < result.ranges.length / 7; blockIndex += 1) {
      const block = mergeBlock(result.ranges, blockIndex);
      const revision = block.kind === 0 ? "base"
        : block.kind === 3 ? "left"
        : block.kind === 2 ? "right"
        : block.kind === 4 ? choices[blockIndex]
        : "left";
      if (revision === undefined) return;
      parts.push(result.inputs[revision].slice(...block[revision]));
    }
    download(new Blob(parts, { type: "text/plain;charset=utf-8" }), "merged.txt");
  }
</script>

<section class="result" aria-labelledby="diff-results">
  <header class="result-bar">
    <div class="result-title">
      <h2 id="diff-results">差分</h2>
      <span class="change-count">{edits.length === 0 ? "変更なし" : "変更 " + edits.length.toLocaleString("ja-JP") + " 件"}</span>
      {#if result.mode === 3 && unresolved > 0}<span class="conflict-count">未解決 {unresolved} 件</span>{/if}
    </div>
    <div class="result-actions">
      <button type="button" disabled={active === 0} onclick={() => active -= 1}>前へ</button>
      <button type="button" disabled={active + 1 >= edits.length} onclick={() => active += 1}>次へ</button>
      {#if edits.length > 0}
        <button type="button" aria-pressed={showMarkdown} onclick={toggleMarkdown}>Markdownプレビュー</button>
      {/if}
      <button type="button" class="primary" disabled={unresolved > 0} onclick={save}>保存</button>
    </div>
  </header>
  <div class="display-options" role="group" aria-label="差分の表示">
    <label><input type="checkbox" bind:checked={omit} />変更のない行を省略</label>
    <label><input type="checkbox" bind:checked={words} disabled={formatted || !edits.length} />単語単位で強調</label>
  </div>
  {#if edits.length > 0}
    {#if previewError}
      <p class="empty" role="alert">この範囲を読み取れませんでした。</p>
    {:else if loading}
      <p class="empty" role="status">差分を表示しています。</p>
    {:else}
      {#if showMarkdown}
        <p class="empty" role="status">
          {#if markdownError}プレビューを開けませんでした。差分は原文で表示しています。
          {:else if !markdownModule}プレビューを読み込んでいます。
          {:else}Markdownプレビュー中は単語の強調を休止します。
          {/if}
        </p>
      {/if}
      {#if words && !formatted && !highlights}
        <p class="limit" role="status">{typeof Intl.Segmenter !== "function" ? "このブラウザーでは単語を区切れません。" : "変更範囲が大きいため、この箇所は行単位で表示します。"}</p>
      {/if}
      {#if context}<Context input={context.before} preceding />{/if}
      <div class="diff-columns" class:three={result.mode === 3}>
        {#each snippets as part, number}
          <div class="diff-column">
            <div class="revision-title">{result.mode === 2 ? (number === 0 ? "変更前" : "変更後") : labels[part.revision]}</div>
            <div class="change" class:removed={number === 0} class:added={number > 0}>
              <span aria-hidden="true">{number === 0 ? "−" : "+"}</span>
              {#if showMarkdown && markdownModule && part.changed}
                <markdownModule.default text={part.changed} />
              {:else}
                {@const runs = highlights?.[number]}
                {#if runs && part.changed}
                  <pre>{#each runs as run}{#if run.changed}<mark>{run.text}</mark>{:else}{run.text}{/if}{/each}</pre>
                {:else}
                  <pre>{part.changed || "（この側にテキストなし）"}</pre>
                {/if}
              {/if}
            </div>
            {#if part.truncated}<p class="limit">表示は先頭4 KiBまで</p>{/if}
          </div>
        {/each}
      </div>
      {#if context}<Context input={context.after} />{/if}
      <footer class="result-footer" aria-live="polite">
        <span>変更 {active + 1} / {edits.length.toLocaleString("ja-JP")}</span>
        {#if conflict && index !== undefined}
          {@const conflictIndex = index}
          <fieldset>
            <legend>競合の解決</legend>
            {#each revisions as revision}
              <button
                type="button"
                aria-pressed={choices[conflictIndex] === revision}
                onclick={() => { choices[conflictIndex] = revision; }}
              >{labels[revision]}を採用</button>
            {/each}
          </fieldset>
        {/if}
      </footer>
    {/if}
  {:else}
    <p class="empty" role="status">比較したテキストに差分はありません。</p>
    {#if context}<Context input={context.before} />{/if}
  {/if}
</section>
