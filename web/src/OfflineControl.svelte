<script lang="ts">
  import { onMount } from "svelte";
  import { cacheChanged, readCacheState, type CacheState } from "./messages";

  const build = document.querySelector<HTMLMetaElement>('meta[name="diff-build"]')?.content;
  const supported = Boolean(build && "serviceWorker" in navigator);
  const version = build ?? "";
  let availability = $state<"empty" | "ready" | "reload" | "update" | "failure">("empty");
  let busy = $state(false);
  let retained = $state(false);
  let refreshPending = false;

  function command(worker: ServiceWorker, action: string): Promise<CacheState> {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        channel.port1.close();
        reject(new Error("Offline action timed out"));
      }, 12000);

      channel.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
        clearTimeout(timer);
        channel.port1.close();
        const state = readCacheState(data);
        if (!state) reject(new Error("Offline asset operation failed"));
        else resolve(state);
      };
      worker.postMessage({ action, version }, [channel.port2]);
    });
  }

  async function status() {
    if (busy) return;
    try {
      const controller = navigator.serviceWorker.controller;
      const worker = controller ?? (await navigator.serviceWorker.getRegistration())?.active;
      if (!worker) { availability = "empty"; retained = false; return; }
      const cached = await command(worker, "status");
      retained = cached.retained;
      availability = !cached.available ? "empty"
        : controller ? "ready" : "reload";
    } catch {
      availability = "failure";
    }
  }

  async function prepare() {
    busy = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await navigator.serviceWorker.register("/service-worker.js", { updateViaCache: "none" });
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error("Offline worker did not start")), 10000);
        }),
      ]);
      const worker = navigator.serviceWorker.controller ?? registration.active;
      if (!worker) throw new Error("Offline worker not available");
      const cached = await command(worker, "prepare");
      retained = cached.retained;
      if (cached.version !== version) availability = "update";
      else if (!cached.available) availability = "failure";
      else availability = navigator.serviceWorker.controller ? "ready" : "reload";
    } catch {
      availability = "failure";
    } finally {
      clearTimeout(timeout);
      busy = false;
      if (refreshPending) { refreshPending = false; void status(); }
    }
  }

  async function remove() {
    busy = true;
    try {
      const controller = navigator.serviceWorker.controller
        ?? (await navigator.serviceWorker.getRegistration())?.active;
      if (controller) {
        const result = await command(controller, "remove");
        if (result.retained) throw new Error("Offline data was not removed");
      }
      retained = false;
      availability = "empty";
    } catch {
      availability = "failure";
    } finally {
      busy = false;
      if (refreshPending) { refreshPending = false; void status(); }
    }
  }

  onMount(() => {
    if (!supported) return;
    void status();
    const handle = (event: MessageEvent<unknown>) => {
      if (!cacheChanged(event.data)) return;
      if (busy) refreshPending = true;
      else void status();
    };
    navigator.serviceWorker.addEventListener("message", handle);
    navigator.serviceWorker.addEventListener("controllerchange", status);
    return () => {
      navigator.serviceWorker.removeEventListener("message", handle);
      navigator.serviceWorker.removeEventListener("controllerchange", status);
    };
  });
</script>

{#if supported}
  <div class="offline-controls">
    <span role="status">
      {#if busy}オフライン設定を更新しています。
      {:else if availability === "ready"}オフライン利用可
      {:else if availability === "reload"}準備済み。再読み込みして有効にできます。
      {:else if availability === "update"}版を切り替えるには、ほかのタブを閉じて開き直してください。
      {:else if availability === "failure"}オフライン設定を更新できませんでした。
      {/if}
    </span>
    <button type="button" class="compact" disabled={busy || availability === "ready" || availability === "reload"} onclick={prepare}>オフラインの準備</button>
    {#if retained}
      <button type="button" class="compact" disabled={busy} onclick={remove}>準備データを削除</button>
    {/if}
  </div>
{/if}

<style>
  .offline-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 14px; }
  .offline-controls span:empty { display: none; }
</style>
