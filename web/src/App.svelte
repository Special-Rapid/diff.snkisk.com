<script lang="ts">
  const isolated = import.meta.env.MODE === "isolated";
  import { tick } from "svelte";
  import { readProof } from "./messages";
  import { requestRanges, verificationFor } from "./assist";
  import InputPane from "./InputPane.svelte";
  import OfflineControl from "./OfflineControl.svelte";
  import Result from "./Result.svelte";
  import { compare } from "./engine";
  import type { Comparison, Inputs, Mode, Revision } from "./engine";

  import Split from "./Split.svelte";
  let { split = false }: { split?: boolean } = $props();
  let advanced = $state(false);

  const baseSample = "利用案内\n\n当サービスのご利用にあたってのご案内です。\n\nお支払い方法\nご利用料金のお支払いは、以下の方法からお選びいただけます。\n- クレジットカード（VISA、Mastercard、JCB）\n- 銀行振込\n- コンビニ決済\n\n詳細はヘルプをご確認ください。";
  const leftSample = baseSample.replace("- 銀行振込", "- 銀行振込（振込手数料はお客様のご負担）");
  const rightSample = baseSample.replace("Mastercard、JCB", "Mastercard、JCB、American Express")
    .replace("- 銀行振込", "- 銀行振込（手数料無料）");

  let mode = $state<Mode>(2);
  let text = $state<Record<Revision, string>>({ base: "", left: "", right: "" });
  let files = $state<Record<Revision, File | null>>({ base: null, left: null, right: null });
  const showSplit = $derived(!isolated && split && !advanced && mode === 2 && !files.left && !files.right);
  let result = $state<Comparison | null>(null);
  let running = $state<AbortController | null>(null);
  let message = $state("");
  let failed = $state(false);

  let setting = $state<"local" | "auto" | "assist" | "full">("local");
  let consent = $state<{ pair: string; size: number; start: () => void; decide: (proof: string) => void } | null>(null);
  let verify = $state("");
  let frame = $state<HTMLIFrameElement>();
  let allowButton = $state<HTMLButtonElement>();
  let compareButton = $state<HTMLButtonElement>();
  let sent = $state<"" | "本文" | "行ID">("");
  const verificationOrigin = isolated ? null : verificationFor(location.origin);
  const jobsAvailable = import.meta.env["VITE_CONTAINER_JOBS"] === "true" && !!verificationOrigin;

  function acceptProof(event: MessageEvent<unknown>) {
    if (!verify || event.origin !== verificationOrigin || !frame?.contentWindow ||
        event.source !== frame.contentWindow) return;
    const proof = readProof(event.data, verify);
    if (proof !== null) consent?.decide(proof);
  }

  async function offer(body: Uint8Array<ArrayBuffer>, side: number, signal: AbortSignal, full?: Inputs) {
    if (isolated || !verificationOrigin || signal.aborted || !navigator.onLine) return null;
    const proof = await new Promise<string>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => decide("");
      function decide(value: string) {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        consent = null;
        verify = "";
        if (!signal.aborted) compareButton?.focus();
        resolve(value);
      }
      signal.addEventListener("abort", cancel, { once: true });
      consent = { pair: full && mode === 3 ? "基準・左・右" : mode === 2 ? "変更前と変更後" : side === 1 ? "基準と左" : "基準と右",
        size: full ? panels.reduce((n, p) => n + full[p.revision].size, 0) : body.byteLength, decide,
        start() {
          if (verify || signal.aborted) return;
          verify = crypto.randomUUID();
          message = "クラウドの利用確認中です。";
          timer = setTimeout(cancel, 60_000);
          void tick().then(() => { if (!signal.aborted && verify) frame?.focus(); });
        },
      };
      message = "送信する内容を確認してください。";
      void tick().then(() => { if (consent && !signal.aborted) allowButton?.focus(); });
    });
    if (signal.aborted) return null;
    if (!proof) {
      message = "端末内で比較しています。";
      return null;
    }
    message = "クラウドの受付を確認しています。";
    try {
      if (full) {
        const { compareInCloud } = await import("./cloud");
        signal.throwIfAborted();
        return await compareInCloud(mode, full, signal, proof, () => {
          sent = "本文";
          message = "本文を送信してクラウドで比較しています。";
        });
      }
      return await requestRanges(body, proof, signal, () => {
        sent = "行ID";
        message = "行IDを送信して比較しています。";
      });
    } catch {
      if (!signal.aborted) message = "クラウドが利用できないため、端末内で比較しています。";
      return null;
    }
  }

  const panels = $derived<{ revision: Revision; label: string }[]>(mode === 2
    ? [{ revision: "left", label: "元のテキスト（変更前）" }, { revision: "right", label: "比較するテキスト（変更後）" }]
    : [{ revision: "base", label: "基準のテキスト" }, { revision: "left", label: "左のテキスト" }, { revision: "right", label: "右のテキスト" }]);

  function invalidate() {
    running?.abort();
    running = null;
    sent = "";
    result = null;
    message = "";
    failed = false;
  }

  function clearInputs() {
    invalidate();
    text = { base: "", left: "", right: "" };
    files = { base: null, left: null, right: null };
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
      const inputs = { base: blob("base"), left: blob("left"), right: blob("right") };
      const assist = !!verificationOrigin && (setting === "assist" || (setting === "auto" &&
        panels.reduce((n, p) => n + inputs[p.revision].size, 0) >= 1_000_000));
      const full = jobsAvailable && setting === "full";
      const next = await compare(mode, inputs, controller.signal, assist || full
        ? (body, side) => offer(body, side, controller.signal, full ? inputs : undefined)
        : undefined, full);
      if (running !== controller) return;
      result = next;
      message = next.assisted ? (full ? "クラウドの比較結果を端末で照合しました。" : "クラウド補助で比較が完了しました。")
        : sent ? sent + "の送信を試みた後、端末内で比較を完了しました。"
        : full ? "本文を送信せず、端末内で比較を完了しました。"
        : assist ? "行IDを送信せず、端末内で比較を完了しました。" : "比較が完了しました。";
    } catch (error) {
      if (running !== controller) return;
      failed = !controller.signal.aborted;
      message = failed ? (error instanceof Error ? error.message : "比較に失敗しました。") : "比較を取り消しました。";
      if (sent) message += " 送信済みの" + sent + "は取り消せません。";
    } finally {
      if (running === controller) {
        running = null;
        controller.abort();
      }
    }
  }
</script>

<svelte:window onmessage={acceptProof} onpagehide={() => { if (isolated) clearInputs(); }} />

{#if !isolated && showSplit}
  <Split {text} ontext={setText} more={() => { invalidate(); advanced = true; }} />
  <div class="trial-offline"><OfflineControl /></div>
{:else}
<div class="workspace">
  <header class="masthead">
    <span class="wordmark">diff.snkisk.com</span>
    <span class="local-status">{sent ? sent + "の送信を試行済み" : "本文は端末内"}</span>
  </header>
  <main>
    {#if split}
      <button onclick={() => { invalidate(); advanced = false; }}
        disabled={mode !== 2 || !!files.left || !!files.right}>左右エディターに戻る</button>
      {#if mode !== 2 || files.left || files.right}<small>2-way にしてファイルを外すと戻れます。</small>{/if}
    {/if}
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
          ontext={(value: string) => setText(revision, value)}
          onfile={(value: File | null) => setFile(revision, value)}
        />
      {/each}
    </div>
    <div class="toolbar">
      <div class="toolbar-actions">
        <button class="primary" type="button" bind:this={compareButton} onclick={() => running ? running.abort() : run()}>
          {running ? "取り消す" : "比較する"}
        </button>
        {#if isolated}
          <span>隔離検証用・端末内のみ</span>
          <button type="button" onclick={clearInputs}>入力と結果を消去</button>
        {:else}
          <label class="processing">処理方法
            <select bind:value={setting} onchange={invalidate}>
              <option value="local">端末内のみ</option>
              <option value="auto">自動（大容量で提案）</option>
              <option value="assist">クラウド補助を試す</option>
              {#if jobsAvailable}<option value="full">クラウドで比較（本文を送信）</option>{/if}
            </select>
          </label>
        {/if}
        <button type="button" onclick={example}>サンプル</button>
      </div>
      {#if !isolated}<OfflineControl />{/if}
      <span class="encoding">文字コード：UTF-8</span>
    </div>
    {#if consent}
      <section class="consent" aria-labelledby="offer-title">
        {#if setting === "full"}
          <h2 id="offer-title">{consent.pair}の本文を送信しますか？</h2>
          <p>Cloudflareで利用確認後、本文 {consent.size.toLocaleString("ja-JP")} バイトを送信します。ファイル名は送りません。機密情報は「端末内で続ける」を選んでください。</p>
          <p>本文と結果は非公開のクラウドに一時保存します。取得後や取消時に削除を依頼し、受付から15分でアクセスを停止します。削除完了まで時間がかかる場合があります。</p>
        {:else}
          <h2 id="offer-title">{consent.pair}の行IDを送信しますか？</h2>
          <p>送信量は {consent.size.toLocaleString("ja-JP")} バイトです。本文とファイル名は端末に残ります。行IDから行の順序や繰り返しが分かります。</p>
          <p>同意するとCloudflareで利用確認を行い、受付後に行IDを送信します。行IDは保存しません。利用できない場合は端末内で比較します。</p>
        {/if}
        {#if verify && verificationOrigin}
          <iframe title="クラウド利用の確認" bind:this={frame} src={verificationOrigin + "/api/cloud/check?channel=" + verify} referrerpolicy="no-referrer"></iframe>
        {/if}
        <div class="toolbar-actions">
          <button type="button" class="primary" bind:this={allowButton} disabled={!!verify}
            onclick={() => consent?.start()}>
            今回だけ同意して送信
          </button>
          <button type="button" onclick={() => consent?.decide("")}>端末内で続ける</button>
        </div>
      </section>
    {/if}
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
{/if}
