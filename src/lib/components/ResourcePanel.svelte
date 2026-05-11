<script lang="ts">
  import DownloadMenu from "./DownloadMenu.svelte";
  import LayerPicker from "./LayerPicker.svelte";
  import { detectFormat } from "$lib/hdx/formats";
  import type { LayerSource } from "$lib/db/loader";
  import type { CkanDataset, CkanResource } from "$lib/hdx/types";

  let {
    resource,
    dataset,
    cachedGeoJSON,
    loading,
    switching,
    progress,
    error,
    layers,
    selectedLayerId,
    onBack,
    onPickResource,
    onSelectLayer,
    ensureLayerLoaded,
  }: {
    resource: CkanResource | null;
    dataset: CkanDataset | null;
    cachedGeoJSON: string | null;
    loading: boolean;
    switching: boolean;
    progress: { loaded: number; total: number | null } | null;
    error: string | null;
    layers: LayerSource[];
    selectedLayerId: string | null;
    onBack: () => void;
    onPickResource: (resource: CkanResource, datasetTitle: string) => void;
    onSelectLayer: (id: string) => void;
    ensureLayerLoaded: (id: string) => Promise<void>;
  } = $props();

  const selectedLayer = $derived(
    layers.find((l) => l.id === selectedLayerId) ?? null,
  );

  const stem = $derived(buildStem(resource, selectedLayer, layers.length));

  function sanitizeStem(s: string): string {
    return s.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "hdx-export";
  }

  function buildStem(
    r: CkanResource | null,
    layer: LayerSource | null,
    layerCount: number,
  ): string {
    const base = r ? sanitizeStem(r.name || r.id) : "hdx-export";
    if (layerCount > 1 && layer) {
      return `${base}__${sanitizeStem(layer.displayName)}`;
    }
    return base;
  }

  async function beforeExport(): Promise<void> {
    if (selectedLayerId) await ensureLayerLoaded(selectedLayerId);
  }

  function fmtSize(n: number | null | undefined): string {
    if (n == null) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  function pct(p: { loaded: number; total: number | null } | null): string {
    if (!p || !p.total) return "";
    return `${Math.round((p.loaded / p.total) * 100)}%`;
  }

  function shortUrl(url: string): string {
    try {
      const u = new URL(url);
      const path = u.pathname;
      return u.hostname + (path.length > 30 ? path.slice(0, 30) + "…" : path);
    } catch {
      return url;
    }
  }

  const siblings = $derived(
    dataset && resource
      ? (dataset.resources ?? []).filter((r) => r.id !== resource.id)
      : [],
  );
</script>

<div class="panel">
  <button class="back" type="button" onclick={onBack}>← Back to browse</button>

  {#if dataset}
    <header class="head">
      <h2>{dataset.title}</h2>
      <p class="org">{dataset.organization?.title ?? ""}</p>
      <p class="hdx-link">
        <a href="https://data.humdata.org/dataset/{dataset.name}" target="_blank" rel="noreferrer">
          View on HDX ↗
        </a>
      </p>
    </header>
  {/if}

  {#if resource}
    <section class="resource">
      <h3>{resource.name || resource.id}</h3>
      <dl class="kv">
        <dt>Format</dt>
        <dd>{resource.format}</dd>
        {#if resource.size}
          <dt>Size</dt>
          <dd>{fmtSize(resource.size)}</dd>
        {/if}
        {#if resource.last_modified}
          <dt>Modified</dt>
          <dd>{resource.last_modified.slice(0, 10)}</dd>
        {/if}
        {#if dataset?.license_title}
          <dt>License</dt>
          <dd>{dataset.license_title}</dd>
        {/if}
        <dt>Source</dt>
        <dd>
          <a href={resource.url} target="_blank" rel="noreferrer">{shortUrl(resource.url)}</a>
        </dd>
      </dl>
    </section>
  {/if}

  {#if loading}
    <p class="status">Downloading… {pct(progress)}</p>
  {:else if error}
    <p class="status status-error">{error}</p>
  {:else if cachedGeoJSON && resource}
    {#if layers.length > 1}
      <LayerPicker
        {layers}
        {selectedLayerId}
        busy={switching}
        onSelect={onSelectLayer}
      />
    {/if}
    <div class="actions">
      <DownloadMenu
        primaryLabel="Download GeoJSON"
        filenameStem={stem}
        cachedGeoJSON={cachedGeoJSON ?? undefined}
        disabled={switching}
        {beforeExport}
      />
    </div>
  {/if}

  {#if siblings.length > 0}
    <section class="siblings">
      <h4>Other resources in this dataset</h4>
      <ul>
        {#each siblings as r (r.id)}
          {@const f = detectFormat(r)}
          <li>
            <button
              type="button"
              class="sibling"
              disabled={!f.loadable}
              title={f.loadable ? "Load this resource" : "Format not supported for preview"}
              onclick={() => onPickResource(r, dataset?.title ?? r.name)}
            >
              <span class="sib-name">{r.name || r.id}</span>
              <span class="sib-fmt">{r.format}</span>
            </button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
    padding: 1rem;
    overflow-y: auto;
    height: 100%;
    box-sizing: border-box;
  }
  .back {
    align-self: flex-start;
    background: transparent;
    border: 1px solid transparent;
    color: #1d4ed8;
    font-size: 0.8rem;
    padding: 0.25rem 0.5rem;
    border-radius: 6px;
    cursor: pointer;
  }
  .back:hover {
    background: #eff6ff;
  }
  .head h2 {
    margin: 0;
    font-size: 1.05rem;
    line-height: 1.3;
    color: #111;
  }
  .org {
    margin: 0.2rem 0 0;
    font-size: 0.8rem;
    color: #6b7280;
  }
  .hdx-link {
    margin: 0.4rem 0 0;
    font-size: 0.75rem;
  }
  .hdx-link a {
    color: #1d4ed8;
  }
  .resource {
    border-top: 1px solid #e5e7eb;
    padding-top: 0.75rem;
  }
  .resource h3 {
    margin: 0 0 0.4rem;
    font-size: 0.9rem;
    font-weight: 600;
    word-break: break-word;
  }
  .kv {
    display: grid;
    grid-template-columns: 90px 1fr;
    gap: 0.25rem 0.75rem;
    font-size: 0.8rem;
    margin: 0;
  }
  .kv dt {
    color: #6b7280;
  }
  .kv dd {
    margin: 0;
    word-break: break-word;
  }
  .kv a {
    color: #1d4ed8;
  }
  .status {
    margin: 0;
    font-size: 0.85rem;
    color: #6b7280;
  }
  .status-error {
    color: #b91c1c;
    word-break: break-word;
  }
  .actions {
    display: flex;
  }
  .siblings {
    border-top: 1px solid #e5e7eb;
    padding-top: 0.75rem;
  }
  .siblings h4 {
    margin: 0 0 0.4rem;
    font-size: 0.8rem;
    font-weight: 600;
    color: #374151;
  }
  .siblings ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .sibling {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.5rem;
    background: transparent;
    border: 1px solid #e5e7eb;
    border-radius: 4px;
    text-align: left;
    cursor: pointer;
    font-size: 0.8rem;
  }
  .sibling:hover:not(:disabled) {
    background: #eff6ff;
    border-color: #93c5fd;
  }
  .sibling:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .sib-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sib-fmt {
    color: #6b7280;
    font-size: 0.7rem;
  }
</style>
