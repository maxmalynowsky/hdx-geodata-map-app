<script lang="ts">
  import type { LayerSource } from "$lib/db/loader";

  let {
    layers,
    selectedLayerId,
    busy,
    onSelect,
  }: {
    layers: LayerSource[];
    selectedLayerId: string | null;
    busy: boolean;
    onSelect: (id: string) => void;
  } = $props();

  const useRadios = $derived(layers.length <= 5);

  function fmtCount(n: number | undefined): string {
    if (n === undefined) return "";
    return ` (${n.toLocaleString()})`;
  }

  function handleSelectChange(e: Event) {
    const id = (e.currentTarget as HTMLSelectElement).value;
    onSelect(id);
  }
</script>

<section class="lp">
  <h4 class="lp-label">Layer</h4>
  {#if useRadios}
    <ul class="lp-list" role="radiogroup" aria-label="Layer">
      {#each layers as l (l.id)}
        <li>
          <label class="lp-row" class:lp-row-active={l.id === selectedLayerId}>
            <input
              type="radio"
              name="layer-picker"
              value={l.id}
              checked={l.id === selectedLayerId}
              disabled={busy}
              onchange={() => onSelect(l.id)}
            />
            <span class="lp-name">{l.displayName}</span>
            {#if l.featureCount !== undefined}
              <span class="lp-count">{fmtCount(l.featureCount)}</span>
            {/if}
          </label>
        </li>
      {/each}
    </ul>
  {:else}
    <select
      class="lp-select"
      aria-label="Layer"
      disabled={busy}
      value={selectedLayerId ?? ""}
      onchange={handleSelectChange}
    >
      {#each layers as l (l.id)}
        <option value={l.id}>
          {l.displayName}{fmtCount(l.featureCount)}
        </option>
      {/each}
    </select>
  {/if}
  {#if busy}
    <p class="lp-busy">Switching layer…</p>
  {/if}
</section>

<style>
  .lp {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    border-top: 1px solid #e5e7eb;
    padding-top: 0.75rem;
  }
  .lp-label {
    margin: 0;
    font-size: 0.8rem;
    font-weight: 600;
    color: #374151;
  }
  .lp-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .lp-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.35rem 0.5rem;
    border: 1px solid transparent;
    border-radius: 4px;
    cursor: pointer;
    font-size: 0.8rem;
  }
  .lp-row:hover {
    background: #f3f4f6;
  }
  .lp-row-active {
    background: #eff6ff;
    border-color: #93c5fd;
  }
  .lp-row input {
    margin: 0;
    cursor: pointer;
  }
  .lp-row input:disabled {
    cursor: not-allowed;
  }
  .lp-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lp-count {
    color: #6b7280;
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
  }
  .lp-select {
    width: 100%;
    padding: 0.4rem 0.5rem;
    font-size: 0.85rem;
    border: 1px solid #e5e7eb;
    border-radius: 4px;
    background: #fff;
  }
  .lp-select:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .lp-busy {
    margin: 0;
    font-size: 0.75rem;
    color: #6b7280;
  }
</style>
