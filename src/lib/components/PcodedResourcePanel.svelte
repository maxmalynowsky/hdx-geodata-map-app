<script lang="ts">
  import { detectTabularFormat } from "$lib/pcoded/formats";
  import type { PaintDomain } from "$lib/pcoded/join";
  import type { CkanDataset, CkanResource } from "$lib/hdx/types";

  let {
    resource,
    dataset,
    loading,
    progress,
    error,
    availableLevels,
    selectedLevel,
    numericColumns,
    selectedColumn,
    rowCount,
    matchedCount,
    domain,
    iso3,
    onBack,
    onPickResource,
    onSelectLevel,
    onSelectColumn,
  }: {
    resource: CkanResource | null;
    dataset: CkanDataset | null;
    loading: boolean;
    progress: { loaded: number; total: number | null } | null;
    error: string | null;
    availableLevels: number[];
    selectedLevel: number | null;
    numericColumns: string[];
    selectedColumn: string | null;
    rowCount: number | null;
    matchedCount: number | null;
    domain: PaintDomain | null;
    iso3: string | null;
    onBack: () => void;
    onPickResource: (resource: CkanResource, datasetTitle: string) => void;
    onSelectLevel: (level: number) => void;
    onSelectColumn: (column: string | null) => void;
  } = $props();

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

  function fmtValue(v: number): string {
    if (!Number.isFinite(v)) return String(v);
    const abs = Math.abs(v);
    if (abs === 0) return "0";
    if (abs < 0.01 || abs >= 1e6) return v.toExponential(2);
    if (Number.isInteger(v)) return v.toLocaleString();
    return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  const siblings = $derived(
    dataset && resource
      ? (dataset.resources ?? []).filter((r) => r.id !== resource.id)
      : [],
  );

  // Legend stops mirror the paint ramp in MapView.
  const legendStops = [
    "#f7fbff",
    "#c6dbef",
    "#6baed6",
    "#2171b5",
    "#08306b",
  ];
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
        {#if iso3}
          <dt>Country</dt>
          <dd>{iso3}</dd>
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
    <p class="status">Loading… {pct(progress)}</p>
  {:else if error}
    <p class="status status-error">{error}</p>
  {:else if rowCount != null}
    <section class="join">
      <p class="stats">
        {rowCount.toLocaleString()} row{rowCount === 1 ? "" : "s"}
        {#if matchedCount != null}
          · {matchedCount.toLocaleString()} P-code match{matchedCount === 1 ? "" : "es"}
        {/if}
      </p>

      {#if availableLevels.length === 0}
        <p class="hint">No admin P-code columns detected in this resource.</p>
      {:else}
        <div class="control">
          <label>
            <span class="lbl">Admin level</span>
            <select
              value={selectedLevel}
              onchange={(e) => onSelectLevel(Number((e.currentTarget as HTMLSelectElement).value))}
            >
              {#each availableLevels as lvl}
                <option value={lvl}>ADM{lvl}</option>
              {/each}
            </select>
          </label>
        </div>

        <div class="control">
          <label>
            <span class="lbl">Choropleth value</span>
            <select
              value={selectedColumn ?? ""}
              onchange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value;
                onSelectColumn(v === "" ? null : v);
              }}
            >
              <option value="">— Outlines only —</option>
              {#each numericColumns as col}
                <option value={col}>{col}</option>
              {/each}
            </select>
          </label>
        </div>

        {#if selectedColumn && domain}
          <div class="legend">
            <div class="legend-bar">
              {#each legendStops as c}
                <span class="legend-cell" style={`background:${c}`}></span>
              {/each}
            </div>
            <div class="legend-labels">
              <span>{fmtValue(domain.min)}</span>
              <span>{fmtValue(domain.median)}</span>
              <span>{fmtValue(domain.max)}</span>
            </div>
          </div>
        {/if}

        {#if numericColumns.length === 0}
          <p class="hint">No numeric columns detected — showing outlines only.</p>
        {/if}
      {/if}
    </section>
  {/if}

  {#if siblings.length > 0}
    <section class="siblings">
      <h4>Other resources in this dataset</h4>
      <ul>
        {#each siblings as r (r.id)}
          {@const f = detectTabularFormat(r)}
          <li>
            <button
              type="button"
              class="sibling"
              disabled={!f.loadable}
              title={f.loadable ? "Load this resource" : "Format not supported"}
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
  .resource,
  .join,
  .siblings {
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
  .stats {
    margin: 0 0 0.5rem;
    font-size: 0.8rem;
    color: #374151;
  }
  .control {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin-bottom: 0.5rem;
  }
  .control label {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.75rem;
    color: #6b7280;
  }
  .control select {
    padding: 0.35rem 0.5rem;
    font-size: 0.85rem;
    border: 1px solid #d1d5db;
    border-radius: 4px;
    background: #fff;
  }
  .control select:focus {
    outline: 2px solid #1d4ed8;
    outline-offset: -1px;
  }
  .legend {
    margin-top: 0.5rem;
  }
  .legend-bar {
    display: flex;
    height: 12px;
    border-radius: 3px;
    overflow: hidden;
    border: 1px solid #e5e7eb;
  }
  .legend-cell {
    flex: 1;
  }
  .legend-labels {
    display: flex;
    justify-content: space-between;
    margin-top: 0.2rem;
    font-size: 0.7rem;
    color: #6b7280;
  }
  .hint {
    margin: 0.4rem 0 0;
    font-size: 0.75rem;
    color: #9ca3af;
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
