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
  import { urlState, type AppMode } from "$lib/state/url.svelte";
  import {
    PCODED_TABLE,
    disposeTabular,
    downloadTabular,
    ingestTabular,
    registerTabular,
  } from "$lib/pcoded/load";
  import {
    detectIso3,
    introspectPcodedData,
    type PcodedSchema,
  } from "$lib/pcoded/introspect";
  import { buildJoinValues, type PaintDomain } from "$lib/pcoded/join";
  import { PcodeRowCache } from "$lib/pcoded/popup";
  import BrowsePanel from "./BrowsePanel.svelte";
  import MapView, { type PcodedMapApi } from "./MapView.svelte";
  import ModeTabs from "./ModeTabs.svelte";
  import PcodedBrowsePanel from "./PcodedBrowsePanel.svelte";
  import PcodedResourcePanel from "./PcodedResourcePanel.svelte";
  import ResourceIdInput from "./ResourceIdInput.svelte";
  import ResourcePanel from "./ResourcePanel.svelte";

  // ── Geodata state ────────────────────────────────────────────────────────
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
  let pcodedApi: PcodedMapApi | null = null;

  let activeLoadToken = 0;
  let activeSwitchToken = 0;

  let activeMaterializedLayerId: string | null = null;
  let currentRegistered: OpfsRegistered[] | null = null;

  const CACHE_LIMIT = 3;
  const geoJsonCache = new Map<string, JoinedGeoJSON>();

  // ── Pcoded state ─────────────────────────────────────────────────────────
  let pResource = $state<CkanResource | null>(null);
  let pDataset = $state<CkanDataset | null>(null);
  let pLoading = $state(false);
  let pProgress = $state<DownloadProgress | null>(null);
  let pError = $state<string | null>(null);
  let pSchema = $state<PcodedSchema | null>(null);
  let pRowCount = $state<number | null>(null);
  let pMatchedCount = $state<number | null>(null);
  let pSelectedLevel = $state<number | null>(null);
  let pSelectedColumn = $state<string | null>(null);
  let pDomain = $state<PaintDomain | null>(null);
  let pIso3 = $state<string | null>(null);

  let activePcodedToken = 0;
  let pcodedTabularRef: { name: string; format: string; handle: FileSystemFileHandle } | null = null;
  let pcodedRowCache: PcodeRowCache | null = null;

  // ── Geodata cache helpers ────────────────────────────────────────────────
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
    void urlState.mode;
    void urlState.resourceId;
    void urlState.query;
    void urlState.org;
    void urlState.country;
    void urlState.format;
    void urlState.layer;
    void urlState.pcodedResource;
    void urlState.pcodedQuery;
    void urlState.pcodedOrg;
    void urlState.pcodedCountry;
    void urlState.pcodedFormat;
    void urlState.pcodedColumn;
    void urlState.adminLevel;
    urlState.writeToLocation();
  });

  // ── Geodata pipeline ─────────────────────────────────────────────────────
  $effect(() => {
    const id = urlState.resourceId;
    const ready = duckdbState.ready;
    const mode = urlState.mode;
    if (mode !== "geodata") return;
    if (!id) {
      untrack(() => {
        resetGeodataLoaded();
      });
      return;
    }
    if (!ready) return;
    untrack(() => {
      void runLoad(id);
    });
  });

  $effect(() => {
    const wanted = urlState.layer;
    const list = layers;
    if (urlState.mode !== "geodata") return;
    if (!wanted || list.length === 0) return;
    if (selectedLayerId === wanted) return;
    if (!list.some((l) => l.id === wanted)) return;
    untrack(() => {
      void switchLayer(wanted);
    });
  });

  function resetGeodataLoaded() {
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

    const prevRegistered = currentRegistered;
    currentRegistered = null;
    if (prevRegistered && duckdbState.db) {
      void disposeRegisteredFiles(duckdbState.db, prevRegistered);
    }

    try {
      const r = await getResource(resourceId);
      if (token !== activeLoadToken) return;
      resource = r;

      try {
        const ds = await getDataset(r.package_id);
        if (token !== activeLoadToken) return;
        dataset = ds;
      } catch {
        dataset = null;
      }

      const fmt = detectFormat(r);
      if (!fmt.loadable) {
        throw new Error(
          `Format "${r.format}" is not supported for in-browser preview yet. Use the source link to download directly.`,
        );
      }

      const prep = await downloadAndPrepare(
        r,
        (p) => {
          if (token === activeLoadToken) progress = p;
        },
      );
      if (token !== activeLoadToken) return;

      const db = duckdbState.db;
      const conn = duckdbState.conn;
      if (!db || !conn) throw new Error("DuckDB not ready");
      await registerOpfsHandles(db, prep.registered);
      if (token !== activeLoadToken) {
        await disposeRegisteredFiles(db, prep.registered);
        return;
      }
      currentRegistered = prep.registered;

      const discovered = await discoverLayers(conn, prep.registered);
      if (token !== activeLoadToken) return;

      resetFormatsCache();
      layers = discovered;

      const initialId = pickInitialLayerId(discovered);
      selectedLayerId = initialId;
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

  async function handleGeodataBack() {
    activeLoadToken++;
    urlState.resourceId = null;
    urlState.layer = null;
    await clearSessionDownloads().catch(() => {});
    resetGeodataLoaded();
  }

  function handlePickResource(r: CkanResource) {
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

  // ── Pcoded pipeline ──────────────────────────────────────────────────────
  $effect(() => {
    const id = urlState.pcodedResource;
    const ready = duckdbState.ready;
    const mode = urlState.mode;
    if (mode !== "pcoded") return;
    if (!id) {
      untrack(() => {
        resetPcodedLoaded();
      });
      return;
    }
    if (!ready) return;
    untrack(() => {
      void runPcodedLoad(id);
    });
  });

  function resetPcodedLoaded() {
    activePcodedToken++;
    pResource = null;
    pDataset = null;
    pLoading = false;
    pProgress = null;
    pError = null;
    pSchema = null;
    pRowCount = null;
    pMatchedCount = null;
    pSelectedLevel = null;
    pSelectedColumn = null;
    pDomain = null;
    pIso3 = null;
    pcodedRowCache?.clear();
    pcodedRowCache = null;
    pcodedApi?.clearPmtilesLayer();
    pcodedApi?.hidePopup();
    pcodedApi?.setHoverHandler(null);
    const conn = duckdbState.conn;
    if (conn) void conn.query(`DROP TABLE IF EXISTS ${PCODED_TABLE}`).catch(() => {});
    if (pcodedTabularRef && duckdbState.db) {
      void disposeTabular(duckdbState.db, pcodedTabularRef);
    }
    pcodedTabularRef = null;
  }

  async function runPcodedLoad(resourceId: string) {
    const token = ++activePcodedToken;
    pLoading = true;
    pError = null;
    pProgress = null;
    pSchema = null;
    pRowCount = null;
    pMatchedCount = null;
    pSelectedLevel = null;
    pSelectedColumn = null;
    pDomain = null;
    pIso3 = null;
    pcodedRowCache?.clear();
    pcodedRowCache = null;
    pcodedApi?.clearPmtilesLayer();
    pcodedApi?.hidePopup();

    if (pcodedTabularRef && duckdbState.db) {
      // Await so the OPFS handle's exclusive lock is released before we try to
      // open a new writable on (potentially the same) handle below.
      await disposeTabular(duckdbState.db, pcodedTabularRef).catch(() => {});
      pcodedTabularRef = null;
    }

    try {
      const r = await getResource(resourceId);
      if (token !== activePcodedToken) return;
      pResource = r;

      let ds: CkanDataset | null = null;
      try {
        ds = await getDataset(r.package_id);
        if (token !== activePcodedToken) return;
      } catch {
        ds = null;
      }
      pDataset = ds;
      pIso3 = detectIso3(ds);

      const db = duckdbState.db;
      const conn = duckdbState.conn;
      if (!db || !conn) throw new Error("DuckDB not ready");

      const prepared = await downloadTabular(r, (p) => {
        if (token === activePcodedToken) pProgress = p;
      });
      if (token !== activePcodedToken) {
        // not strictly needed since prepared wasn't registered yet
        return;
      }
      pcodedTabularRef = prepared;
      await registerTabular(db, prepared);
      if (token !== activePcodedToken) {
        await disposeTabular(db, prepared);
        pcodedTabularRef = null;
        return;
      }

      const ingest = await ingestTabular(conn, prepared);
      if (token !== activePcodedToken) return;
      pRowCount = ingest.rowCount;

      const schema = await introspectPcodedData(conn, ingest.hxlTags);
      if (token !== activePcodedToken) return;
      pSchema = schema;

      if (schema.availableLevels.length === 0) {
        throw new Error(
          "No admin P-code columns detected (looked for adm{1..4}_pcode and variants). This resource may not be usable for P-code map joins.",
        );
      }

      const initialLevel = pickInitialLevel(schema.availableLevels);
      pSelectedLevel = initialLevel;
      if (urlState.adminLevel !== initialLevel) {
        urlState.adminLevel = schema.availableLevels.length > 1 ? initialLevel : null;
      }

      const initialColumn = pickInitialColumn(schema.numericColumns);
      pSelectedColumn = initialColumn;
      if (initialColumn !== urlState.pcodedColumn) {
        urlState.pcodedColumn = initialColumn;
      }

      pcodedRowCache = new PcodeRowCache(conn, schema.pcodeForLevel[initialLevel]);

      await applyJoinToMap(token, initialLevel, initialColumn);
    } catch (e) {
      if (token !== activePcodedToken) return;
      pError = e instanceof Error ? e.message : String(e);
      console.error("P-coded load failed:", e);
    } finally {
      if (token === activePcodedToken) {
        pLoading = false;
        pProgress = null;
      }
    }
  }

  function pickInitialLevel(levels: number[]): number {
    if (levels.length === 0) return 1;
    const wanted = urlState.adminLevel;
    if (wanted != null && levels.includes(wanted)) return wanted;
    return levels[levels.length - 1];
  }

  function pickInitialColumn(columns: string[]): string | null {
    const wanted = urlState.pcodedColumn;
    if (wanted && columns.includes(wanted)) return wanted;
    return columns[0] ?? null;
  }

  async function applyJoinToMap(
    token: number,
    level: number,
    column: string | null,
  ): Promise<void> {
    const conn = duckdbState.conn;
    const schema = pSchema;
    if (!conn || !schema) return;
    const pcodeColumn = schema.pcodeForLevel[level];
    if (!pcodeColumn) return;

    const { values, domain } = await buildJoinValues(conn, pcodeColumn, column);
    if (token !== activePcodedToken) return;
    pDomain = domain;
    pMatchedCount = values.size;

    if (!pcodedApi) return;
    await pcodedApi.setPmtilesLayer({
      level: level as 1 | 2 | 3 | 4,
      iso3: pIso3,
      pcodeProperty: `adm${level}_pcode`,
      paintDomain: domain,
      values,
    });
    if (token !== activePcodedToken) return;

    if (pIso3) pcodedApi.fitToIso3(pIso3);

    // Refresh hover handler with the active pcode column (for the row cache).
    pcodedRowCache = new PcodeRowCache(conn, pcodeColumn);
    pcodedApi.setHoverHandler(async (pcode, lngLat) => {
      if (!pcode) {
        pcodedApi?.hidePopup();
        return;
      }
      const row = await pcodedRowCache?.lookup(pcode);
      if (row == null) {
        pcodedApi?.showPopup(
          lngLat,
          `<div class="popup-empty">No row matched ${escapeHtml(pcode)}</div>`,
        );
      } else {
        pcodedApi?.showPopup(lngLat, renderRowHtml(row));
      }
    });
  }

  function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) =>
      c === "&"
        ? "&amp;"
        : c === "<"
          ? "&lt;"
          : c === ">"
            ? "&gt;"
            : c === '"'
              ? "&quot;"
              : "&#39;",
    );
  }

  function renderRowHtml(row: Record<string, unknown>): string {
    const entries = Object.entries(row);
    if (!entries.length) return `<div class="popup-empty">No attributes</div>`;
    const rows = entries
      .slice(0, 30)
      .map(([k, v]) => {
        const val = v === null || v === undefined ? "" : String(v);
        return `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(val)}</td></tr>`;
      })
      .join("");
    const truncated =
      entries.length > 30 ? `<div class="popup-trunc">+ ${entries.length - 30} more</div>` : "";
    return `<table class="popup-table">${rows}</table>${truncated}`;
  }

  function handlePcodedBack() {
    activePcodedToken++;
    urlState.pcodedResource = null;
    urlState.pcodedColumn = null;
    urlState.adminLevel = null;
    resetPcodedLoaded();
  }

  function handlePcodedPickResource(r: CkanResource) {
    urlState.pcodedColumn = null;
    urlState.adminLevel = null;
    urlState.pcodedResource = r.id;
  }

  function handlePcodedSelectLevel(level: number) {
    if (pSelectedLevel === level) return;
    pSelectedLevel = level;
    urlState.adminLevel = pSchema && pSchema.availableLevels.length > 1 ? level : null;
    const token = ++activePcodedToken; // sub-operation, bump to invalidate any prior in-flight
    void applyJoinToMap(token, level, pSelectedColumn);
  }

  function handlePcodedSelectColumn(column: string | null) {
    if (pSelectedColumn === column) return;
    pSelectedColumn = column;
    urlState.pcodedColumn = column;
    const level = pSelectedLevel;
    if (level == null) return;
    const token = ++activePcodedToken;
    void applyJoinToMap(token, level, column);
  }

  // ── Mode tab switching ──────────────────────────────────────────────────
  function handleModeChange(m: AppMode) {
    if (m === urlState.mode) return;
    if (m === "geodata") {
      activePcodedToken++;
      pcodedApi?.clearPmtilesLayer();
      pcodedApi?.hidePopup();
      pcodedApi?.setHoverHandler(null);
    } else {
      activeLoadToken++;
      clearMap?.();
    }
    urlState.mode = m;
  }
</script>

<div class="layout">
  <aside class="sidebar">
    <header class="brand">
      <h1>HDX Geodata Map</h1>
      <p>
        Browse, preview, and convert geodata or visualize P-coded data from
        <a href="https://data.humdata.org" target="_blank" rel="noreferrer">data.humdata.org</a>.
      </p>
    </header>

    <ModeTabs mode={urlState.mode} onChange={handleModeChange} />

    {#if urlState.mode === "geodata"}
      <ResourceIdInput onSubmit={handleSubmitResourceId} />
    {/if}

    {#if duckdbState.initError}
      <p class="state state-error">DuckDB failed to start: {duckdbState.initError}</p>
    {:else if !duckdbState.ready}
      <p class="state">Starting DuckDB…</p>
    {/if}

    <div class="content">
      {#if urlState.mode === "geodata"}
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
            onBack={handleGeodataBack}
            onPickResource={handlePickResource}
            onSelectLayer={handleSelectLayer}
            ensureLayerLoaded={ensureLayerLoaded}
          />
        {:else}
          <BrowsePanel onPickResource={handlePickResource} />
        {/if}
      {:else if urlState.pcodedResource}
        <PcodedResourcePanel
          resource={pResource}
          dataset={pDataset}
          loading={pLoading}
          progress={pProgress}
          error={pError}
          availableLevels={pSchema?.availableLevels ?? []}
          selectedLevel={pSelectedLevel}
          numericColumns={pSchema?.numericColumns ?? []}
          selectedColumn={pSelectedColumn}
          rowCount={pRowCount}
          matchedCount={pMatchedCount}
          domain={pDomain}
          iso3={pIso3}
          onBack={handlePcodedBack}
          onPickResource={handlePcodedPickResource}
          onSelectLevel={handlePcodedSelectLevel}
          onSelectColumn={handlePcodedSelectColumn}
        />
      {:else}
        <PcodedBrowsePanel onPickResource={handlePcodedPickResource} />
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
      registerPcodedApi={(api: PcodedMapApi) => {
        pcodedApi = api;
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
