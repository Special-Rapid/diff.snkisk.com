<script lang="ts">
  let {
    label, id, text, file, ontext, onfile,
  }: {
    label: string;
    id: string;
    text: string;
    file: File | null;
    ontext: (text: string) => void;
    onfile: (file: File | null) => void;
  } = $props();

  let picker: HTMLInputElement;
  let scrollTop = $state(0);
  const gutterRows = Array.from({ length: 13 }, (_, index) => index);
  const firstLine = $derived(Math.floor(scrollTop / 24));
</script>

<section class="input-pane" aria-labelledby={id + "-title"}>
  <div class="pane-bar">
    <label id={id + "-title"} for={id}>{label}</label>
    <button class="compact" type="button" aria-label={label + "のファイルを開く"} onclick={() => picker.click()}>
      ファイルを開く
    </button>
    <input
      bind:this={picker}
      hidden
      type="file"
      accept="text/*,.txt,.md,.csv,.log"
      onchange={(event) => {
        const selected = event.currentTarget.files?.[0];
        if (selected) onfile(selected);
        event.currentTarget.value = "";
      }}
    />
  </div>
  {#if file}
    <div class="file-pane" id={id}>
      <strong>{file.name}</strong>
      <span>{new Intl.NumberFormat("ja-JP").format(file.size)} bytes</span>
      <button class="compact" type="button" onclick={() => onfile(null)}>ファイルを外す</button>
    </div>
  {:else}
    <div class="editor">
      <div class="editor-gutter" aria-hidden="true">
        <div style:transform={"translateY(-" + (scrollTop % 24) + "px)"}>
          {#each gutterRows as row}<span>{firstLine + row + 1}</span>{/each}
        </div>
      </div>
      <textarea
        {id}
        value={text}
        placeholder="テキストを貼り付け"
        autocomplete="off"
        spellcheck="false"
        wrap="off"
        oninput={(event) => ontext(event.currentTarget.value)}
        onscroll={(event) => { scrollTop = event.currentTarget.scrollTop; }}
      ></textarea>
    </div>
  {/if}
</section>
