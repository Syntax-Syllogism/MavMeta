<script lang="ts">
  type Props = {
    currentLastModifiedDate: string;
    changedFiles: string[];
    /** When set, it has to be typed before the overwrite is allowed. */
    confirmPhrase?: string;
    typedConfirmation?: string;
    onOverwrite: () => void;
    onReload: () => void;
    onCancel: () => void;
  };

  let {
    currentLastModifiedDate,
    changedFiles,
    confirmPhrase,
    typedConfirmation = $bindable(""),
    onOverwrite,
    onReload,
    onCancel,
  }: Props = $props();

  const formattedDate = $derived(new Date(currentLastModifiedDate).toLocaleString());
</script>

<div class="modal-backdrop">
  <div
    class="modal conflict-modal"
    role="dialog"
    aria-modal="true"
    aria-label="Deployment conflict"
  >
    <div>
      <p class="eyebrow danger-text">Conflict Detected</p>
      <h2>The org was modified after you loaded this bundle</h2>
    </div>

    <p>
      The bundle was last modified in the org at <strong>{formattedDate}</strong>, which is newer
      than the version you loaded.
    </p>

    {#if changedFiles.length}
      <p>These files changed in the org:</p>
      <ul class="conflict-file-list">
        {#each changedFiles as filePath (filePath)}
          <li>{filePath}</li>
        {/each}
      </ul>
    {:else}
      <p>The changed files could not be identified. A file may have been deleted.</p>
    {/if}

    <p>Overwrite Anyway saves only the files you edited.</p>

    {#if confirmPhrase !== undefined}
      <label>
        <span class="danger-text">Type <code>{confirmPhrase}</code> to overwrite.</span>
        <input
          type="text"
          bind:value={typedConfirmation}
          placeholder={confirmPhrase}
          autocomplete="off"
        />
      </label>
    {/if}

    <div class="modal-actions">
      <button class="btn btn--ghost" type="button" onclick={onCancel}>Cancel</button>
      <button class="btn btn--ghost" type="button" onclick={onReload}>Reload from Org</button>
      <button
        class="btn btn--danger"
        type="button"
        onclick={onOverwrite}
        disabled={confirmPhrase !== undefined && typedConfirmation !== confirmPhrase}
      >
        Overwrite Anyway
      </button>
    </div>
  </div>
</div>

<style>
  .conflict-modal {
    max-width: 520px;
  }

  .conflict-file-list {
    font-size: 13px;
    font-family: monospace;
    background: var(--code-bg, #111);
    padding: 8px 16px;
    border-radius: 4px;
    max-height: 160px;
    overflow-y: auto;
  }
</style>
