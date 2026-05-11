<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { duckdbState, initDuckDB } from "$lib/db/duckdb.svelte";
  import {
    discoverLayers,
    disposeRegisteredFiles,
    loadLayer,
    registerOpfsHandles,
    type LayerSource,
    type OpfsRegistered,
  } from "$lib/db/loader";
  import { buildJoinedGeoJSON, type JoinedGeoJSON } from "$lib/db/serialize";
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
  let layers = $state<LayerSource[]>([]);
  let selectedLayerId = $state<string | null>(null);
  let cachedGeoJSON = $state<string | null>(null);
  let bounds = $state<[number, number, number, number] | null>(null);
  let loading = $state(false);
  let switching = $state(false);
  let progress = $state<DownloadProgress | null>(null);
  let error = $state<string | null>(null);

  let clearMap: (() => void) | null = null;

  // Cancellation tokens — any awaited callback that resumes with a stale token
  // bails out instead of clobbering state from a newer load/switch.
  let activeLoadToken = 0;
  let activeSwitchToken = 0;

  // Which layer is currently materialized into layer_01/layer_attr. Diverges
  // from selectedLayerId when a switch was served from the GeoJSON cache —
  // ensureLayerLoaded() reconciles before an export.
  let activeMaterializedLayerId: string | null = null;
  let currentRegistered: OpfsRegistered[] | null = null;

  const CACHE_LIMIT = 3;
  const geoJsonCache = new Map<string, JoinedGeoJSON>();

  function cacheGet(id: string): JoinedGeoJSON | undefined {
    const v = geoJsonCache.get(id);
    if (v !== undefined) {
      geoJsonCache.delete(id);
      geoJsonCache.set(id, v);
    }
    return v;
  }
  function cacheSet(id: string, value: JoinedGeoJSON): void {
    if (geoJsonCache.has(id)) geoJsonCache.delete(id);
    geoJsonCache.set(id, value);
    while (geoJsonCache.size > CACHE_LIMIT) {
      const oldest = geoJsonCache.keys().next().value;
      if (oldest === undefined) break;
      geoJsonCache.delete(oldest);
    }
  }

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
    void urlState.layer;
    urlState.writeToLocation();
  });

  // Trigger the load pipeline when resourceId changes and DuckDB is ready.
  $effect(() => {
    const id = urlState.resourceId;
    const ready = duckdbState.ready;
    if (!id) {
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

  // Respond to URL-driven layer changes (popstate / shared link) once layers
  // have been discovered. Same-resource layer flips don't reload the resource.
  $effect(() => {
    const wanted = urlState.layer;
    const list = layers;
    if (!wanted || list.length === 0) return;
    if (selectedLayerId === wanted) return;
    if (!list.some((l) => l.id === wanted)) return;
    untrack(() => {
      void switchLayer(wanted);
    });
  });

  function resetLoaded() {
    activeSwitchToken++;
    resource = null;
    dataset = null;
    layers = [];
    selectedLayerId = null;
    cachedGeoJSON = null;
    bounds = null;
    error = null;
    loading = false;
    switching = false;
    progress = null;
    activeMaterializedLayerId = null;
    geoJsonCache.clear();
    clearMap?.();
    const reg = currentRegistered;
    currentRegistered = null;
    if (reg && duckdbState.db) {
      void disposeRegisteredFiles(duckdbState.db, reg);
    }
  }

  function pickInitialLayerId(list: LayerSource[]): string {
    const wanted = urlState.layer;
    if (wanted && list.some((l) => l.id === wanted)) return wanted;
    return list[0].id;
  }

  async function runLoad(resourceId: string) {
    const token = ++activeLoadToken;
    loading = true;
    error = null;
    cachedGeoJSON = null;
    bounds = null;
    progress = null;
    layers = [];
    selectedLayerId = null;
    activeMaterializedLayerId = null;
    geoJsonCache.clear();

    // Dispose any previous resource's registered DuckDB files before loading
    // a new one.
    const prevRegistered = currentRegistered;
    currentRegistered = null;
    if (prevRegistered && duckdbState.db) {
      void disposeRegisteredFiles(duckdbState.db, prevRegistered);
    }

    try {
      // 1. Resource metadata
      const r = await getResource(resourceId);
      if (token !== activeLoadToken) return;
      resource = r;

      // 2. Dataset metadata
      try {
        const ds = await getDataset(r.package_id);
        if (token !== activeLoadToken) return;
        dataset = ds;
      } catch {
        dataset = null;
      }

      // 3. Format check
      const fmt = detectFormat(r);
      if (!fmt.loadable) {
        throw new Error(
          `Format "${r.format}" is not supported for in-browser preview yet. Use the source link to download directly.`,
        );
      }

      // 4. Download → OPFS (unzipping if needed)
      const prep = await downloadAndPrepare(
        r,
        (p) => {
          if (token === activeLoadToken) progress = p;
        },
      );
      if (token !== activeLoadToken) return;

      // 5. Register OPFS handles with DuckDB
      const db = duckdbState.db;
      const conn = duckdbState.conn;
      if (!db || !conn) throw new Error("DuckDB not ready");
      await registerOpfsHandles(db, prep.registered);
      if (token !== activeLoadToken) {
        await disposeRegisteredFiles(db, prep.registered);
        return;
      }
      currentRegistered = prep.registered;

      // 6. Discover layers
      const discovered = await discoverLayers(conn, prep.registered);
      if (token !== activeLoadToken) return;

      resetFormatsCache();
      layers = discovered;

      // 7. Materialize the chosen layer
      const initialId = pickInitialLayerId(discovered);
      selectedLayerId = initialId;
      // For single-layer resources, keep the URL clean.
      urlState.layer = discovered.length > 1 ? initialId : null;

      await materializeLayer(initialId, token);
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

  async function materializeLayer(layerId: string, loadToken: number) {
    const db = duckdbState.db;
    const conn = duckdbState.conn;
    if (!db || !conn) throw new Error("DuckDB not ready");
    const source = layers.find((l) => l.id === layerId);
    if (!source) throw new Error("Layer not found");

    await loadLayer(db, conn, source);
    if (loadToken !== activeLoadToken) return;
    activeMaterializedLayerId = layerId;

    const result = await buildJoinedGeoJSON(conn);
    if (loadToken !== activeLoadToken) return;
    cacheSet(layerId, result);
    cachedGeoJSON = result.geojson;
    bounds = result.bounds;
  }

  async function switchLayer(layerId: string) {
    if (!layers.some((l) => l.id === layerId)) return;
    if (selectedLayerId === layerId && cachedGeoJSON) return;

    const switchToken = ++activeSwitchToken;
    selectedLayerId = layerId;
    urlState.layer = layers.length > 1 ? layerId : null;

    const cached = cacheGet(layerId);
    if (cached) {
      cachedGeoJSON = cached.geojson;
      bounds = cached.bounds;
      return;
    }

    switching = true;
    error = null;
    try {
      const db = duckdbState.db;
      const conn = duckdbState.conn;
      if (!db || !conn) throw new Error("DuckDB not ready");
      const source = layers.find((l) => l.id === layerId);
      if (!source) throw new Error("Layer not found");

      await loadLayer(db, conn, source);
      if (switchToken !== activeSwitchToken) return;
      activeMaterializedLayerId = layerId;

      const result = await buildJoinedGeoJSON(conn);
      if (switchToken !== activeSwitchToken) return;
      cacheSet(layerId, result);
      cachedGeoJSON = result.geojson;
      bounds = result.bounds;
    } catch (e) {
      if (switchToken !== activeSwitchToken) return;
      error = e instanceof Error ? e.message : String(e);
      console.error("Layer switch failed:", e);
    } finally {
      if (switchToken === activeSwitchToken) {
        switching = false;
      }
    }
  }

  async function ensureLayerLoaded(layerId: string) {
    if (activeMaterializedLayerId === layerId) return;
    const db = duckdbState.db;
    const conn = duckdbState.conn;
    if (!db || !conn) throw new Error("DuckDB not ready");
    const source = layers.find((l) => l.id === layerId);
    if (!source) throw new Error("Layer not found");
    await loadLayer(db, conn, source);
    activeMaterializedLayerId = layerId;
  }

  async function handleBack() {
    activeLoadToken++;
    urlState.resourceId = null;
    urlState.layer = null;
    await clearSessionDownloads().catch(() => {});
    resetLoaded();
  }

  function handlePickResource(r: CkanResource, _datasetTitle: string) {
    urlState.layer = null;
    urlState.resourceId = r.id;
  }

  function handleSubmitResourceId(id: string) {
    urlState.layer = null;
    urlState.resourceId = id;
  }

  function handleSelectLayer(id: string) {
    if (id === selectedLayerId) return;
    void switchLayer(id);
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
          {switching}
          {progress}
          {error}
          {layers}
          {selectedLayerId}
          onBack={handleBack}
          onPickResource={handlePickResource}
          onSelectLayer={handleSelectLayer}
          ensureLayerLoaded={ensureLayerLoaded}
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
