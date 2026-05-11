<script lang="ts">
  import { detectFormat } from "$lib/hdx/formats";
  import type { CkanDataset, CkanResource } from "$lib/hdx/types";

  let {
    dataset,
    onPickResource,
  }: {
    dataset: CkanDataset;
    onPickResource: (resource: CkanResource, datasetTitle: string) => void;
  } = $props();

  let expanded = $state(false);

  // Dedup formats; only show the first 4 in the chip strip.
  const formatChips = $derived(
    Array.from(
      new Set(
        (dataset.resources ?? [])
          .map((r) => (r.format ?? "").trim())
          .filter(Boolean),
      ),
    ).slice(0, 4),
  );

  const countries = $derived(
    (dataset.groups ?? [])
      .map((g) => g.display_name ?? g.name)
      .filter(Boolean)
      .slice(0, 3),
  );

  const loadableResources = $derived(
    (dataset.resources ?? []).filter((r) => detectFormat(r).loadable),
  );

  function toggle() {
    expanded = !expanded;
  }

  function fmt(n: number | null | undefined): string {
    if (n == null) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }
</script>

<article class="card" class:expanded>
  <header>
    <button type="button" class="hdr-btn" onclick={toggle}>
      <h3>{dataset.title}</h3>
      <p class="org">{dataset.organization?.title ?? ""}</p>
    </button>
  </header>

  <div class="meta">
    {#if countries.length}
      <span class="chips">
        {#each countries as c}
          <span class="chip chip-country">{c}</span>
        {/each}
      </span>
    {/if}
    {#if formatChips.length}
      <span class="chips">
        {#each formatChips as f}
          <span class="chip chip-fmt">{f}</span>
        {/each}
      </span>
    {/if}
    <span class="count">{dataset.num_resources} resource{dataset.num_resources === 1 ? "" : "s"}</span>
  </div>

  {#if expanded}
    <ul class="resources">
      {#each dataset.resources ?? [] as r}
        {@const f = detectFormat(r)}
        <li>
          <button
            type="button"
            class="res-btn"
            disabled={!f.loadable}
            title={f.loadable ? "Load this resource on the map" : "Format not supported for preview"}
            onclick={() => onPickResource(r, dataset.title)}
          >
            <span class="res-name">{r.name || r.id}</span>
            <span class="res-meta">
              <span class="res-fmt">{r.format}</span>
              {#if r.size}
                <span class="res-size">{fmt(r.size)}</span>
              {/if}
            </span>
          </button>
        </li>
      {/each}
    </ul>
    {#if loadableResources.length === 0}
      <p class="hint">No supported geodata resources in this dataset.</p>
    {/if}
  {/if}
</article>

<style>
  .card {
    border: 1px solid #e5e7eb;
    border-radius: 8px;
    background: #fff;
    overflow: hidden;
  }
  .card.expanded {
    border-color: #93c5fd;
    box-shadow: 0 0 0 2px rgba(29, 78, 216, 0.1);
  }
  header {
    display: block;
  }
  .hdr-btn {
    display: block;
    width: 100%;
    text-align: left;
    background: transparent;
    border: none;
    padding: 0.75rem 0.875rem 0.5rem;
    cursor: pointer;
    color: inherit;
  }
  .hdr-btn:hover {
    background: #f9fafb;
  }
  h3 {
    margin: 0;
    font-size: 0.9rem;
    font-weight: 600;
    line-height: 1.3;
    color: #111;
  }
  .org {
    margin: 0.2rem 0 0;
    font-size: 0.75rem;
    color: #6b7280;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    padding: 0 0.875rem 0.75rem;
    align-items: center;
    font-size: 0.7rem;
  }
  .chips {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .chip {
    padding: 0.1rem 0.4rem;
    border-radius: 4px;
    background: #f3f4f6;
    color: #374151;
  }
  .chip-country {
    background: #dbeafe;
    color: #1e3a8a;
  }
  .chip-fmt {
    background: #f3f4f6;
    color: #4b5563;
  }
  .count {
    margin-left: auto;
    color: #9ca3af;
  }
  .resources {
    list-style: none;
    margin: 0;
    padding: 0.25rem;
    border-top: 1px solid #f3f4f6;
    background: #fafafa;
  }
  .resources li {
    margin: 0;
  }
  .res-btn {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.6rem;
    background: transparent;
    border: none;
    border-radius: 4px;
    text-align: left;
    cursor: pointer;
    font-size: 0.8rem;
    color: inherit;
  }
  .res-btn:hover:not(:disabled) {
    background: #eff6ff;
  }
  .res-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .res-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .res-meta {
    display: inline-flex;
    gap: 0.4rem;
    color: #6b7280;
    font-size: 0.7rem;
  }
  .hint {
    margin: 0.4rem 0.875rem 0.875rem;
    font-size: 0.75rem;
    color: #9ca3af;
  }
</style>
