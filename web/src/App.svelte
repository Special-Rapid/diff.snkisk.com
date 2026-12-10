<script lang="ts">
  import InputPane from "./InputPane.svelte";
  import OfflineControl from "./OfflineControl.svelte";
  import Result from "./Result.svelte";
  import { compare } from "./engine";
  import type { Comparison, Mode, Revision } from "./engine";

  const baseSample = "利用案内\n\n当サービスのご利用にあたってのご案内です。\n\nお支払い方法\nご利用料金のお支払いは、以下の方法からお選びいただけます。\n- クレジットカード（VISA、Mastercard、JCB）\n- 銀行振込\n- コンビニ決済\n\n詳細はヘルプをご確認ください。";
  const leftSample = baseSample.replace("- 銀行振込", "- 銀行振込（振込手数料はお客様のご負担）");
  const rightSample = baseSample.replace("Mastercard、JCB", "Mastercard、JCB、American Express")
    .replace("- 銀行振込", "- 銀行振込（手数料無料）");

  let mode = $state<Mode>(2);
  let text = $state<Record<Revision, string>>({ base: "", left: "", right: "" });
  let files = $state<Record<Revision, File | null>>({ base: null, left: null, right: null });
  let result = $state<Comparison | null>(null);
  let running = $state<AbortController | null>(null);
  let message = $state("");
  let failed = $state(false);

  const panels = $derived<{ revision: Revision; label: string }[]>(mode === 2
    ? [{ revision: "left", label: "元のテキスト（変更前）" }, { revision: "right", label: "比較するテキスト（変更後）" }]
    : [{ revision: "base", label: "基準のテキスト" }, { revision: "left", label: "左のテキスト" }, { revision: "right", label: "右のテキスト" }]);

  function invalidate() {
    running?.abort();
    running = null;
    result = null;
    message = "";
    failed = false;
  }

  function setMode(value: Mode) {
    if (value === mode) return;
    invalidate();
    mode = value;
  }

  function setText(side: Revision, value: string) {
    invalidate();
    text[side] = value;
  }

  function setFile(side: Revision, value: File | null) {
    invalidate();
    files[side] = value;
  }

  function example() {
    invalidate();
    files = { base: null, left: null, right: null };
    text = { base: baseSample, left: mode === 2 ? baseSample : leftSample, right: rightSample };
  }

  async function run() {
    invalidate();
    const controller = new AbortController();
    running = controller;
    message = "比較しています。";
    const blob = (side: Revision) => files[side] ?? new Blob([text[side]]);
    try {
      const next = await compare(mode, { base: blob("base"), left: blob("left"), right: blob("right") }, controller.signal);
      if (running !== controller) return;
      result = next;
      message = "比較が完了しました。";
    } catch (error) {
      if (running !== controller) return;
      failed = !controller.signal.aborted;
      message = failed ? (error instanceof Error ? error.message : "比較に失敗しました。") : "比較を取り消しました。";
    } finally {
      if (running === controller) running = null;
    }
  }
</script>

<div class="workspace">
  <header class="masthead">
    <span class="wordmark">diff.snkisk.com</span>
    <span class="local-status">端末内で処理</span>
  </header>
  <main>
    <h1>テキスト比較</h1>
    <nav aria-label="比較方式" class="tabs">
      <button type="button" aria-pressed={mode === 2} onclick={() => setMode(2)}>2-way</button>
      <button type="button" aria-pressed={mode === 3} onclick={() => setMode(3)}>3-way</button>
    </nav>
    <div class="input-grid" class:three={mode === 3}>
      {#each panels as { revision, label } (revision)}
        <InputPane
          id={"input-" + revision}
          {label}
          text={text[revision]}
          file={files[revision]}
          ontext={(value) => setText(revision, value)}
          onfile={(value) => setFile(revision, value)}
        />
      {/each}
    </div>
    <div class="toolbar">
      <div class="toolbar-actions">
        <button class="primary" type="button" onclick={() => running ? running.abort() : run()}>
          {running ? "取り消す" : "比較する"}
        </button>
        <button type="button" onclick={example}>サンプル</button>
      </div>
      <OfflineControl />
      <span class="encoding">文字コード：UTF-8</span>
    </div>
    {#if failed}
      <p class="status failure" role="alert">{message}</p>
    {:else}
      <p class="status" role="status">{message}</p>
    {/if}
    {#if result}
      {#key result}
        <Result {result} />
      {/key}
    {/if}
  </main>
</div>
