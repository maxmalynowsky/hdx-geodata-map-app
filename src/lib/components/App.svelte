<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { duckdbState, initDuckDB } from "$lib/db/duckdb.svelte";
  import { loadFromOpfsHandles } from "$lib/db/loader";
  import { buildJoinedGeoJSON } from "$lib/db/serialize";
  import { resetFormatsCache } from "$lib/db/export";
  import { getDataset, getResource } from "$lib/hdx/ckan";
  import {
    clearSessionDownloads,
    downloadAndPrepare,
    type DownloadProgress,
  } from "$lib/hdx/download";
  import { detectFormat } from "$lib/hdx/formats";
  import type { CkanDataset, CkanResource } from "$lib/hdx/types";
  import { urlState } from "$lib/state/url.svelte";
  import BrowsePanel from "./BrowsePanel.svelte";
  import MapView from "./MapView.svelte";
  import ResourceIdInput from "./ResourceIdInput.svelte";
  import ResourcePanel from "./ResourcePanel.svelte";

  let resource = $state<CkanResource | null>(null);
  let dataset = $state<CkanDataset | null>(null);
  let cachedGeoJSON = $state<string | null>(null);
  let bounds = $state<[number, number, number, number] | null>(null);
  let loading = $state(false);
  let progress = $state<DownloadProgress | null>(null);
  let error = $state<string | null>(null);

  let clearMap: (() => void) | null = null;

  // The resource ID we last attempted to load. Lets the effect cancel a stale
  // load if the URL flips again mid-pipeline.
  let activeLoadToken = 0;

  onMount(() => {
    urlState.hydrateFromLocation();
    initDuckDB();
  });

  // Sync URL whenever state changes.
  $effect(() => {
    void urlState.resourceId;
    void urlState.query;
    void urlState.org;
    void urlState.country;
    void urlState.format;
    urlState.writeToLocation();
  });

  // Trigger the load pipeline when resourceId changes and DuckDB is ready.
  $effect(() => {
    const id = urlState.resourceId;
    const ready = duckdbState.ready;
    if (!id) {
      // Cleared — wipe loaded state
      untrack(() => {
        resetLoaded();
      });
      return;
    }
    if (!ready) return;
    untrack(() => {
      void runLoad(id);
    });
  });

  function resetLoaded() {
    resource = null;
    dataset = null;
    cachedGeoJSON = null;
    bounds = null;
    error = null;
    loading = false;
    progress = null;
    clearMap?.();
  }

  async function runLoad(resourceId: string) {
    const token = ++activeLoadToken;
    loading = true;
    error = null;
    cachedGeoJSON = null;
    bounds = null;
    progress = null;

    try {
      // 1. Resource metadata
      const r = await getResource(resourceId);
      if (token !== activeLoadToken) return;
      resource = r;

      // 2. Dataset metadata (sibling resources, org, license)
      try {
        const ds = await getDataset(r.package_id);
        if (token !== activeLoadToken) return;
        dataset = ds;
      } catch {
        dataset = null;
      }

      // 3. Format check before downloading
      const fmt = detectFormat(r);
      if (!fmt.loadable) {
        throw new Error(
          `Format "${r.format}" is not supported for in-browser preview yet. Use the source link to download directly.`,
        );
      }

      // 4. Stream into OPFS, unzip if needed
      const prep = await downloadAndPrepare(
        r,
        (p) => {
          if (token === activeLoadToken) progress = p;
        },
      );
      if (token !== activeLoadToken) return;

      // 5. Load into DuckDB
      const db = duckdbState.db;
      const conn = duckdbState.conn;
      if (!db || !conn) throw new Error("DuckDB not ready");
      await loadFromOpfsHandles(db, conn, prep.registered);
      if (token !== activeLoadToken) return;

      // GDAL driver list may differ per session; reset just in case.
      resetFormatsCache();

      // 6. Materialize GeoJSON for the map + bounds
      const { geojson, bounds: bb } = await buildJoinedGeoJSON(conn);
      if (token !== activeLoadToken) return;
      cachedGeoJSON = geojson;
      bounds = bb;
    } catch (e) {
      if (token !== activeLoadToken) return;
      error = e instanceof Error ? e.message : String(e);
      console.error("Load failed:", e);
    } finally {
      if (token === activeLoadToken) {
        loading = false;
        progress = null;
      }
    }
  }

  async function handleBack() {
    activeLoadToken++;
    urlState.resourceId = null;
    await clearSessionDownloads().catch(() => {});
    resetLoaded();
  }

  function handlePickResource(r: CkanResource, _datasetTitle: string) {
    urlState.resourceId = r.id;
  }

  function handleSubmitResourceId(id: string) {
    urlState.resourceId = id;
  }
</script>

<div class="layout">
  <aside class="sidebar">
    <header class="brand">
      <h1>HDX Geodata Map</h1>
      <p>Browse, preview, and convert geodata from <a href="https://data.humdata.org/dataset?ext_geodata=1" target="_blank" rel="noreferrer">data.humdata.org</a>.</p>
    </header>

    <ResourceIdInput onSubmit={handleSubmitResourceId} />

    {#if duckdbState.initError}
      <p class="state state-error">DuckDB failed to start: {duckdbState.initError}</p>
    {:else if !duckdbState.ready}
      <p class="state">Starting DuckDB…</p>
    {/if}

    <div class="content">
      {#if urlState.resourceId}
        <ResourcePanel
          {resource}
          {dataset}
          {cachedGeoJSON}
          {loading}
          {progress}
          {error}
          onBack={handleBack}
          onPickResource={handlePickResource}
        />
      {:else}
        <BrowsePanel onPickResource={handlePickResource} />
      {/if}
    </div>
  </aside>

  <main class="map-container">
    <MapView
      geojson={cachedGeoJSON}
      {bounds}
      registerClear={(fn: () => void) => {
        clearMap = fn;
      }}
    />
  </main>
</div>

<style>
  :global(html, body) {
    margin: 0;
    padding: 0;
    height: 100%;
    font-family:
      -apple-system,
      BlinkMacSystemFont,
      "Segoe UI",
      Roboto,
      "Helvetica Neue",
      Arial,
      sans-serif;
    color: #111;
    background: #f9fafb;
  }
  :global(*, *::before, *::after) {
    box-sizing: border-box;
  }
  .layout {
    display: grid;
    grid-template-columns: 360px 1fr;
    grid-template-rows: minmax(0, 1fr);
    height: 100dvh;
    overflow: hidden;
  }
  .sidebar {
    display: flex;
    flex-direction: column;
    border-right: 1px solid #e5e7eb;
    background: #fff;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  .brand {
    padding: 1rem 1rem 0.5rem;
    border-bottom: 1px solid #f3f4f6;
  }
  .brand h1 {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
  }
  .brand p {
    margin: 0.25rem 0 0;
    font-size: 0.75rem;
    color: #6b7280;
  }
  .brand a {
    color: #1d4ed8;
  }
  .sidebar > :global(.rid-input) {
    padding: 0.75rem 1rem 0;
  }
  .state {
    padding: 0.5rem 1rem;
    margin: 0;
    font-size: 0.8rem;
    color: #6b7280;
  }
  .state-error {
    color: #b91c1c;
    word-break: break-word;
  }
  .content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .content > :global(*) {
    flex: 1;
    min-height: 0;
  }
  .map-container {
    height: 100%;
    overflow: hidden;
    position: relative;
  }
</style>
