<script lang="ts">
  import InputPane from "./InputPane.svelte";
  import OfflineControl from "./OfflineControl.svelte";
  import Result from "./Result.svelte";
  import { compare } from "./engine";
  import { cloudVerificationOrigin, compareInCloud } from "./cloud";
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
  let cloudConsent = $state(false);
  let proofFrame = $state<HTMLIFrameElement>();
  let proof = $state("");
  let checkError = $state(false);
  let checkChannel = $state("");
  let verificationOrigin = $state("");
  let checkingCloud = $state(false);
  let setting = $state<"automatic" | "local" | "cloud">("automatic");
  let inputGeneration = 0;
  let compareButton: HTMLButtonElement;
  let usesCloud = $state(false);

  const panels = $derived<{ revision: Revision; label: string }[]>(mode === 2
    ? [{ revision: "left", label: "元のテキスト（変更前）" }, { revision: "right", label: "比較するテキスト（変更後）" }]
    : [{ revision: "base", label: "基準のテキスト" }, { revision: "left", label: "左のテキスト" }, { revision: "right", label: "右のテキスト" }]);

  function invalidate() {
    inputGeneration += 1;
    running?.abort();
    running = null;
    result = null;
    message = "";
    failed = false;
    cloudConsent = false;
    proof = "";
    checkError = false;
    usesCloud = false;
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

  function setProcessing(event: Event) {
    invalidate();
    const select = event.currentTarget as HTMLSelectElement;
    if (select.value === "automatic" || select.value === "local" || select.value === "cloud") {
      setting = select.value;
    }
  }

  async function showCloudConsent() {
    const generation = inputGeneration;
    checkingCloud = true;
    try {
      const origin = navigator.onLine ? await cloudVerificationOrigin() : null;
      if (generation !== inputGeneration) return false;
      if (!origin) return false;
      verificationOrigin = origin;
      checkChannel = crypto.randomUUID();
      cloudConsent = true;
      return true;
    } finally {
      checkingCloud = false;
    }
  }

  function acceptCloudProof(event: MessageEvent) {
    if (!cloudConsent || event.source !== proofFrame?.contentWindow || event.origin !== verificationOrigin
      || event.data?.channel !== checkChannel) return;
    if (event.data?.type === "cloud-check-ok" && typeof event.data.proof === "string"
      && event.data.proof.length > 0 && event.data.proof.length <= 2048) {
      proof = event.data.proof;
      checkError = false;
    } else if (["cloud-check-expired", "cloud-check-error"].includes(event.data?.type)) {
      proof = "";
      checkError = event.data.type === "cloud-check-error";
    }
  }

  $effect(() => {
    if (!cloudConsent || proof || checkError) return;
    const timer = setTimeout(() => { checkError = true; }, 12000);
    return () => clearTimeout(timer);
  });

  const inputBlob = (side: Revision) => files[side] ?? new Blob([text[side]]);

  async function chooseComparison() {
    if (running) { running.abort(); return; }
    if (checkingCloud) return;
    if (setting === "local") { await run(); return; }

    const sizes = panels.map(({ revision }) => inputBlob(revision).size);
    const preferCloud = sizes.every((size) => size <= 40_000_000)
      && sizes.reduce((sum, size) => sum + size, 0) > 30_000_000;
    if (setting === "automatic" && !preferCloud) { await run(); return; }
    if (setting === "cloud" && sizes.some((size) => size > 40_000_000)) {
      failed = true;
      message = "クラウド処理は各入力40 MBまでです。";
      return;
    }
    const generation = inputGeneration;
    if (await showCloudConsent() || generation !== inputGeneration) return;
    if (setting === "automatic") { await run(); return; }
    failed = true;
    message = "クラウド処理は現在利用できません。";
  }

  async function run(remote = false, authorisation = "") {
    if (cloudConsent) compareButton.focus();
    invalidate();
    const controller = new AbortController();
    running = controller;
    usesCloud = remote;
    message = "比較しています。";
    try {
      const inputs = { base: inputBlob("base"), left: inputBlob("left"), right: inputBlob("right") };
      const next = remote ? await compareInCloud(mode, inputs, controller.signal, authorisation)
        : await compare(mode, inputs, controller.signal);
      if (running !== controller) return;
      result = next;
      message = "比較が完了しました。";
    } catch (error) {
      if (running !== controller) return;
      failed = !controller.signal.aborted;
      usesCloud = false;
      message = failed ? (error instanceof Error ? error.message : "比較に失敗しました。") : "比較を取り消しました。";
      if (failed && !remote && setting === "automatic") void showCloudConsent();
    } finally {
      if (running === controller) running = null;
    }
  }
</script>

<svelte:window onmessage={acceptCloudProof} />

<div class="workspace">
  <header class="masthead">
    <span class="wordmark">diff.snkisk.com</span>
    <span class="local-status">{usesCloud ? "クラウドで処理" : "端末内で処理"}</span>
  </header>
  <main>
    <h1>テキスト比較</h1>
    <p class="encoding">行単位・UTF-8</p>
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
        <button class="primary" type="button" aria-disabled={checkingCloud} bind:this={compareButton} onclick={chooseComparison}>
          {running ? "取り消す" : "比較する"}
        </button>
        <button type="button" onclick={example}>サンプル</button>
        <label class="processing-control">
          処理方法
          <select value={setting} onchange={setProcessing}>
            <option value="automatic">自動</option>
            <option value="local">端末内のみ</option>
            <option value="cloud">クラウド</option>
          </select>
        </label>
      </div>
      <OfflineControl />
    </div>
    {#if cloudConsent}
      <section class="cloud-consent" aria-labelledby="cloud-consent-heading">
        <h2 id="cloud-consent-heading">この入力をクラウドに送信しますか？</h2>
        <p>入力本文をこのサービスへ送信し、比較のために一時保存します。ジョブは作成から15分で失効します。機密情報の取り扱いには対応していません。</p>
        <iframe bind:this={proofFrame} src={verificationOrigin + "/api/cloud/check?channel=" + checkChannel} sandbox="allow-scripts allow-same-origin"
          referrerpolicy="no-referrer" title="クラウド利用の確認"></iframe>
        {#if checkError}<p role="status">クラウド利用を確認できません。端末内で比較できます。</p>
        {:else if !proof}<p role="status">クラウド利用を確認しています。</p>{/if}
        <button class="primary" type="button" disabled={!proof} onclick={() => run(true, proof)}>送信して比較</button>
        <button type="button" onclick={() => run()}>端末内で比較</button>
        <button type="button" onclick={() => { cloudConsent = false; proof = ""; checkError = false; compareButton.focus(); }}>閉じる</button>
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
