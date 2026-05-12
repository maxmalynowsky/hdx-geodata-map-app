<script lang="ts">
  import type { AppMode } from "$lib/state/url.svelte";

  let {
    mode,
    onChange,
  }: {
    mode: AppMode;
    onChange: (m: AppMode) => void;
  } = $props();
</script>

<div class="tabs" role="tablist" aria-label="Browse mode">
  <button
    type="button"
    role="tab"
    class="tab"
    class:active={mode === "geodata"}
    aria-selected={mode === "geodata"}
    onclick={() => onChange("geodata")}
  >
    Geodata
  </button>
  <button
    type="button"
    role="tab"
    class="tab"
    class:active={mode === "pcoded"}
    aria-selected={mode === "pcoded"}
    onclick={() => onChange("pcoded")}
  >
    P-Coded
  </button>
</div>

<style>
  .tabs {
    display: flex;
    gap: 0;
    padding: 0.5rem 1rem 0;
    border-bottom: 1px solid #e5e7eb;
  }
  .tab {
    flex: 1;
    background: transparent;
    border: 1px solid transparent;
    border-bottom: none;
    padding: 0.5rem 0.75rem;
    font-size: 0.8rem;
    font-weight: 500;
    color: #6b7280;
    cursor: pointer;
    border-radius: 6px 6px 0 0;
    margin-bottom: -1px;
  }
  .tab:hover {
    background: #f9fafb;
    color: #111;
  }
  .tab.active {
    background: #fff;
    color: #1d4ed8;
    border-color: #e5e7eb;
    border-bottom-color: #fff;
  }
</style>
