<script lang="ts">
  import { tick } from "svelte";
  import { compare, download, exportDifference } from "./engine";
  import { align, fits, visible } from "./rows";
  import type { Side, Line } from "./rows";
  import { wordDiff } from "./words";
  import { guide } from "./guide";
  import "./split.css";

  let { text, ontext, more }: {
    text: Record<Side, string>;
    ontext: (side: Side, value: string) => void;
    more: () => void;
  } = $props();
  const sides: Side[] = ["left", "right"];
  const names = { left: "変更前", right: "変更後" };
  let words = $state(true), only = $state(false), unified = $state(false);
  let expanded = $state(new Set<number>());
  let active = $state(0);
  let sourceMode = $state(false);
  let composing = $state(false);
  let error = $state("");
  let draft = $state("");
  let editing = $state<{ side: Side; line: Line }>();
  let field = $state<HTMLTextAreaElement>();
  let result = $state.raw<(ReturnType<typeof align> & { ranges: Uint32Array })>();
  const large = $derived(!fits(text.left) || !fits(text.right));
  const empty = $derived(!text.left && !text.right);
  const showing = $derived(!sourceMode && !!result);
  const view = $derived(result ? visible(result.rows, only, expanded, unified) : []);
  const marked = $derived.by(() => {
    const map = new Map<Line, { text: string; changed: boolean }[]>();
    if (!words || !result) return map;
    let budget = 0;
    for (const { left, right, change } of result.rows) {
      if (!change || !left || !right) continue;
      budget += (left.text.length + 1) * (right.text.length + 1);
      if (budget > 2_000_000) return;
      const pair = wordDiff([left, right].map(line => ({ changed: line.text, truncated: false })));
      if (!pair?.[0] || !pair[1]) return;
      map.set(left, pair[0]);
      map.set(right, pair[1]);
    }
    return map;
  });

  $effect(() => {
    const { left, right } = text;
    result = undefined;
    error = "";
    active = 0;
    expanded = new Set();
    if (large || empty || composing) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const inputs = { left: new Blob([left]), right: new Blob([right]), base: new Blob() };
        const { ranges } = await compare(2, inputs, controller.signal);
        if (!controller.signal.aborted) result = { ...align(left, right, ranges), ranges };
      } catch {
        if (!controller.signal.aborted) error = "自動比較できませんでした。詳細比較をお試しください。";
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  function change(side: Side, value: string) {
    sourceMode = true;
    ontext(side, value);
  }

  async function paste(side: Side) {
    sourceMode = true;
    await tick();
    const input = document.getElementById("trial-" + side);
    if (input instanceof HTMLTextAreaElement) {
      input.focus();
      input.select();
    }
  }

  function expand(start: number) {
    const next = new Set(expanded);
    if (next.has(start)) next.delete(start);
    else next.add(start);
    expanded = next;
  }

  function jump(n: number) {
    active = n;
    document.querySelector('[data-change="' + n + '"]')?.scrollIntoView({ block: "center" });
  }

  async function edit(side: Side, line: Line) {
    sourceMode = false;
    editing = { side, line };
    draft = line.text;
    await tick();
    field?.focus();
  }

  function apply() {
    if (!editing) return;
    const { side, line } = editing;
    const original = text[side];
    editing = undefined;
    if (draft !== line.text) ontext(side, original.slice(0, line.offset) + draft + original.slice(line.offset + line.text.length));
  }
</script>

<main class="trial">
  <div class="sticky">
    <div class="top">
      <h1>diff.snkisk.com</h1>
      {#if result}
        <span class="counts" aria-live="polite">
          {#if !result.changes}変更なし{:else}
            <strong>+{result.added}</strong> <b>−{result.removed}</b>
            <span class="meter" aria-hidden="true">
              {#each [0,1,2,3,4] as i}<i class:plus={i < Math.round(5 * result.added / (result.added + result.removed))}></i>{/each}
            </span>
          {/if}
        </span>
        <div class="arrows">
          <button aria-label="前の変更" disabled={active < 2 || !!editing} onclick={() => jump(active - 1)}>←</button>
          <button aria-label="次の変更" disabled={active >= result.changes || !!editing} onclick={() => jump(active + 1)}>→</button>
        </div>
      {/if}
      <label><input type="checkbox" role="switch" bind:checked={words} />単語を強調</label>
      <label><input type="checkbox" role="switch" disabled={!!editing} bind:checked={only} onchange={() => expanded = new Set()} />変更行のみ</label>
      <button class="save" disabled={!result || !!editing} onclick={() => {
        if (result) download(exportDifference(result.ranges), "diff.json");
      }}>↓ 保存</button>
    </div>
    <div class="controls">
      <strong>{text.left === guide.left && text.right === guide.right ? "サービス運用ガイド.md" : "テキスト比較"}</strong>
      {#each sides as side}
        <button disabled={!!editing} onclick={() => paste(side)}>{names[side]}の入力欄へ</button>
      {/each}
      {#if empty}
        <button onclick={() => { sourceMode = false; ontext("left", guide.left); ontext("right", guide.right); }}>長文サンプル</button>
      {:else if showing}
        <button disabled={!!editing} onclick={() => sourceMode = true}>全文編集</button>
      {/if}
      <button disabled={!!editing} onclick={more}>ファイル・3-way・詳細比較</button>
      <div class="layout">
        <button disabled={!!editing} aria-pressed={!unified} onclick={() => unified = false}>左右</button>
        <button disabled={!!editing} aria-pressed={unified} onclick={() => unified = true}>統一</button>
      </div>
    </div>
    {#if !showing || !unified}
      <div class="headings"><span>変更前（旧版）</span><span>変更後（新版）</span></div>
    {/if}
  </div>
  {#if !showing}
    <div class="sources">
      {#each sides as side}
        <textarea id={"trial-" + side} aria-label={names[side]} placeholder={names[side] + "の本文をここに貼り付け"}
          value={text[side]} spellcheck="false" autocomplete="off"
          oncompositionstart={() => composing = true} oncompositionend={() => composing = false}
          oninput={e => {
            change(side, e.currentTarget.value);
            if (e instanceof InputEvent && e.inputType === "insertFromPaste" && text.left && text.right) sourceMode = false;
          }}></textarea>
      {/each}
    </div>
    <div class="hint" role="status">
      {#if large}長文のため「詳細比較」で比較できます。<button onclick={more}>詳細比較を開く</button>
      {:else if error}{error}
      {:else if empty}左右に貼り付けると、端末内で自動比較します。
      {:else if result}<button class="primary" onclick={() => sourceMode = false}>編集を閉じる</button> 下の行を選んでも編集できます。
      {:else}端末内で比較中…{/if}
    </div>
  {/if}
  {#if result}
    {#if words && !marked}<p role="status">この文章は行単位で表示しています。</p>{/if}
    {#if !result.changes && only}<p>変更のある行はありません。</p>{/if}
    {#each view as row}
      {#if "count" in row}
        <button class="fold" disabled={!!editing} aria-expanded={expanded.has(row.start)} onclick={() => expand(row.start)}>
          {expanded.has(row.start) ? "⌃" : "⌄"}　変更のない {row.count} 行を{expanded.has(row.start) ? "折りたたむ" : "表示"}
        </button>
      {:else}
        <div class="pair" class:unified class:current={active > 0 && active === row.change} data-change={row.change}>
          {#each sides as side}
            {@const line = row[side]}
            {#if !unified || (line && (row.change || side === "right"))}
              {#if line}
                {@const runs = marked?.get(line)}
                <div class="cell" class:old={row.change > 0 && side === "left"} class:newer={row.change > 0 && side === "right"}>
                  {#if unified}<span class="num">{row.left?.number ?? ""}</span>{/if}
                  <span class="num">{unified ? row.right?.number ?? "" : line.number}</span>
                  <span class="sign">{row.change ? side === "left" ? "−" : "+" : ""}</span>
                  {#if editing?.side === side && editing.line.number === line.number}
                    <div class="inline">
                      <textarea bind:this={field} bind:value={draft} aria-label="行を編集"></textarea>
                      <button class="primary" onclick={apply}>反映</button>
                      <button onclick={() => editing = undefined}>取消</button>
                    </div>
                  {:else}
                    <button class="line" disabled={!!editing} title={names[side] + "の" + line.number + "行目を編集"}
                      onclick={() => edit(side, line)}>{#if runs}{#each runs as run}{#if run.changed}<mark>{run.text}</mark>{:else}{run.text}{/if}{/each}{:else}{line.text}{/if}{#if row.change && line.end === line.offset + line.text.length}<small> 改行なし</small>{/if}</button>
                  {/if}
                </div>
              {:else}
                <div class="gap"></div>
              {/if}
            {/if}
          {/each}
        </div>
      {/if}
    {/each}
  {/if}
</main>
