<script lang="ts">
  import {
    cancelUnresolvedDeploy,
    checkUnresolvedDeploy,
    dismissUnresolvedDeploy,
    unresolvedDeploys,
  } from "./unresolved-deploys";

  let checking = $state<Record<string, boolean>>({});

  async function checkStatus(jobId: string) {
    if (checking[jobId]) return;
    checking = { ...checking, [jobId]: true };
    try {
      await checkUnresolvedDeploy(jobId);
    } finally {
      const next = { ...checking };
      delete next[jobId];
      checking = next;
    }
  }
</script>

{#if $unresolvedDeploys.length}
  <section class="unresolved-deploys" aria-label="Unresolved deploys">
    {#each $unresolvedDeploys as deploy (deploy.jobId)}
      <div class="unresolved-deploy">
        <div class="unresolved-deploy__text">
          <strong>{deploy.resolved ? "Finished" : "Status unknown"}: {deploy.label}</strong>
          <span>{deploy.orgUsername} · job {deploy.jobId}</span>
          <span>{deploy.message}</span>
        </div>
        {#if !deploy.resolved}
          <button
            class="btn btn--ghost"
            type="button"
            disabled={checking[deploy.jobId] === true}
            onclick={() => void checkStatus(deploy.jobId)}
          >
            Check status
          </button>
          <button
            class="btn btn--ghost"
            type="button"
            onclick={() => void cancelUnresolvedDeploy(deploy.jobId)}
          >
            Cancel deploy
          </button>
        {/if}
        {#if deploy.resolved || deploy.checkFailed}
          <button
            class="btn btn--ghost"
            type="button"
            onclick={() => dismissUnresolvedDeploy(deploy.jobId)}
          >
            Dismiss
          </button>
        {/if}
      </div>
    {/each}
  </section>
{/if}

<style>
  .unresolved-deploys {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    max-height: 30vh;
    overflow-y: auto;
  }

  .unresolved-deploy {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    border: 1px solid currentColor;
    border-radius: 6px;
  }

  .unresolved-deploy__text {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
