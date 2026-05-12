<script lang="ts">
  import { searchDatasets } from "$lib/hdx/ckan";
  import type { CkanResource, FacetEntry, SearchResponse } from "$lib/hdx/types";
  import { urlState } from "$lib/state/url.svelte";
  import PcodedDatasetCard from "./PcodedDatasetCard.svelte";

  let {
    onPickResource,
  }: {
    onPickResource: (resource: CkanResource, datasetTitle: string) => void;
  } = $props();

  let response = $state<SearchResponse | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);

  let searchTimer: number | undefined;
  $effect(() => {
    const q = urlState.pcodedQuery;
    const orgs = urlState.pcodedOrg;
    const countries = urlState.pcodedCountry;
    const formats = urlState.pcodedFormat;

    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      runSearch(q, orgs, countries, formats);
    }, 250);
    return () => {
      if (searchTimer !== undefined) clearTimeout(searchTimer);
    };
  });

  async function runSearch(q: string, orgs: string[], countries: string[], formats: string[]) {
    loading = true;
    error = null;
    try {
      const fq: string[] = [];
      for (const o of orgs) fq.push(`organization:${quoteFq(o)}`);
      for (const c of countries) fq.push(`groups:${quoteFq(c)}`);
      for (const f of formats) fq.push(`res_format:${quoteFq(f)}`);
      response = await searchDatasets({
        q,
        fq,
        withFacets: true,
        rows: 30,
        filter: "pcoded",
      });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      response = null;
    } finally {
      loading = false;
    }
  }

  function quoteFq(v: string): string {
    if (/[\s:"']/.test(v)) return `"${v.replace(/"/g, '\\"')}"`;
    return v;
  }

  function isActive(field: "pcodedOrg" | "pcodedCountry" | "pcodedFormat", name: string): boolean {
    return urlState[field].includes(name);
  }
</script>

<div class="browse">
  <input
    class="search"
    type="search"
    placeholder="Search HDX P-coded datasets…"
    bind:value={urlState.pcodedQuery}
    aria-label="Search HDX P-coded datasets"
  />

  {#if response?.facets}
    <div class="facets">
      {@render facetGroup("Organization", "pcodedOrg", response.facets.organization ?? [])}
      {@render facetGroup("Country", "pcodedCountry", response.facets.groups ?? [])}
      {@render facetGroup("Format", "pcodedFormat", response.facets.res_format ?? [])}
    </div>
  {/if}

  {#if loading && !response}
    <p class="state">Loading…</p>
  {:else if error}
    <p class="state state-error">Search failed: {error}</p>
  {:else if response}
    <p class="state">{response.count.toLocaleString()} results</p>
    <ul class="results">
      {#each response.results as ds (ds.id)}
        <li><PcodedDatasetCard dataset={ds} {onPickResource} /></li>
      {/each}
    </ul>
    {#if response.results.length === 0}
      <p class="state">No matches.</p>
    {/if}
  {/if}
</div>

{#snippet facetGroup(
  label: string,
  field: "pcodedOrg" | "pcodedCountry" | "pcodedFormat",
  items: FacetEntry[],
)}
  {@const activeCount = urlState[field].length}
  <details class="facet">
    <summary>
      {label}
      {#if activeCount > 0}<span class="badge">{activeCount}</span>{/if}
    </summary>
    <ul>
      {#each items.slice(0, 12) as it (it.name)}
        <li>
          <label>
            <input
              type="checkbox"
              checked={isActive(field, it.name)}
              onchange={() => urlState.toggle(field, it.name)}
            />
            <span class="lbl">{it.display_name}</span>
            <span class="cnt">{it.count}</span>
          </label>
        </li>
      {/each}
    </ul>
  </details>
{/snippet}

<style>
  .browse {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 1rem;
    overflow-y: auto;
    height: 100%;
    box-sizing: border-box;
  }
  .search {
    padding: 0.55rem 0.75rem;
    border: 1px solid #d1d5db;
    border-radius: 6px;
    font-size: 0.9rem;
  }
  .search:focus {
    outline: 2px solid #1d4ed8;
    outline-offset: -1px;
  }
  .facets {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .facet {
    border: 1px solid #e5e7eb;
    border-radius: 6px;
    background: #fff;
  }
  .facet > summary {
    list-style: none;
    cursor: pointer;
    padding: 0.5rem 0.75rem;
    font-size: 0.8rem;
    font-weight: 500;
    display: flex;
    gap: 0.4rem;
    align-items: center;
  }
  .facet > summary::-webkit-details-marker {
    display: none;
  }
  .badge {
    background: #1d4ed8;
    color: #fff;
    border-radius: 999px;
    padding: 0 0.5rem;
    font-size: 0.7rem;
  }
  .facet ul {
    list-style: none;
    margin: 0;
    padding: 0.25rem 0.5rem 0.5rem;
    max-height: 200px;
    overflow-y: auto;
  }
  .facet li label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.2rem 0.25rem;
    font-size: 0.8rem;
    cursor: pointer;
  }
  .facet li label:hover {
    background: #f9fafb;
  }
  .lbl {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cnt {
    color: #9ca3af;
    font-size: 0.7rem;
  }
  .state {
    margin: 0;
    font-size: 0.75rem;
    color: #6b7280;
  }
  .state-error {
    color: #b91c1c;
  }
  .results {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
</style>
