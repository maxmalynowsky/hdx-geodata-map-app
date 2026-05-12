<script lang="ts">
  import type {
    FilterSpecification,
    GeoJSONSource,
    Map as MaplibreMap,
    Popup as MaplibrePopup,
    StyleSpecification,
  } from "maplibre-gl";
  import "maplibre-gl/dist/maplibre-gl.css";
  import { onDestroy, onMount } from "svelte";

  export interface PcodedSetOpts {
    level: 1 | 2 | 3 | 4;
    iso3: string | null;
    pcodeProperty: string;
    paintDomain: { min: number; q1: number; median: number; q3: number; max: number } | null;
    values: Map<string, number>;
  }

  export interface PcodedMapApi {
    setPmtilesLayer(opts: PcodedSetOpts): Promise<void>;
    clearPmtilesLayer(): void;
    setHoverHandler(handler: PcodedHoverHandler | null): void;
    showPopup(lngLat: { lng: number; lat: number }, html: string): void;
    hidePopup(): void;
    fitToIso3(iso3: string): void;
  }

  export type PcodedHoverHandler = (
    pcode: string | null,
    lngLat: { lng: number; lat: number },
  ) => void;

  let {
    geojson = null,
    bounds = null,
    registerClear = undefined,
    registerPcodedApi = undefined,
  }: {
    geojson?: string | null;
    bounds?: [number, number, number, number] | null;
    registerClear?: (fn: () => void) => void;
    registerPcodedApi?: (api: PcodedMapApi) => void;
  } = $props();

  const PMTILES_BASE = "https://hdx-boundaries-explorer.fieldmaps.io/pmtiles";

  let container: HTMLDivElement | undefined;
  let map: MaplibreMap | undefined;
  let popup: MaplibrePopup | undefined;
  let blobUrl: string | undefined;
  let spinning = false;
  let animFrame: number | undefined;
  let lastTime: number | undefined;
  const SPIN_SPEED = 6;

  let pmtilesProtocolRegistered = false;
  let pcodedHoverHandler: PcodedHoverHandler | null = null;
  let pcodedActiveLevel: 1 | 2 | 3 | 4 | null = null;
  let pcodedActivePcodeProperty: string | null = null;
  let spinSuppressed = false;

  function spinStep(timestamp: number) {
    if (!spinning || !map) return;
    if (lastTime !== undefined) {
      const delta = (timestamp - lastTime) / 1000;
      const center = map.getCenter();
      center.lng -= SPIN_SPEED * delta;
      map.setCenter(center);
    }
    lastTime = timestamp;
    animFrame = requestAnimationFrame(spinStep);
  }

  function startSpin() {
    if (spinSuppressed) return;
    spinning = true;
    lastTime = undefined;
    animFrame = requestAnimationFrame(spinStep);
  }

  function stopSpin() {
    spinSuppressed = true;
    if (!spinning) return;
    spinning = false;
    if (animFrame !== undefined) cancelAnimationFrame(animFrame);
  }

  const polyFilter: FilterSpecification = [
    "match",
    ["geometry-type"],
    ["Polygon", "MultiPolygon"],
    true,
    false,
  ];
  const lineFilter: FilterSpecification = [
    "match",
    ["geometry-type"],
    ["LineString", "MultiLineString"],
    true,
    false,
  ];
  const pointFilter: FilterSpecification = [
    "match",
    ["geometry-type"],
    ["Point", "MultiPoint"],
    true,
    false,
  ];

  const lineWidth = [
    "interpolate",
    ["linear"],
    ["zoom"],
    4,
    0.2,
    10,
    0.6,
    14,
    1,
  ] as unknown as number;

  $effect(() => {
    const b = bounds;
    if (!b || !map) return;
    function apply() {
      if (!map || !b) return;
      const [minLng, minLat, maxLng, maxLat] = b;
      stopSpin();
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        { padding: 40, animate: true },
      );
    }
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  });

  $effect(() => {
    const data = geojson;
    if (!data || !map) return;

    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    const url = blobUrl;

    function apply() {
      if (!map) return;
      if (map.getSource("layer")) {
        (map.getSource("layer") as GeoJSONSource).setData(url);
      } else {
        map.addSource("layer", { type: "geojson", data: url });
        map.addLayer({
          id: "layer-fill",
          type: "fill",
          source: "layer",
          filter: polyFilter,
          paint: { "fill-color": "#1d4ed8", "fill-opacity": 0.35 },
        });
        map.addLayer({
          id: "layer-poly-line",
          type: "line",
          source: "layer",
          filter: polyFilter,
          paint: { "line-color": "#1d4ed8", "line-width": lineWidth },
        });
        map.addLayer({
          id: "layer-line",
          type: "line",
          source: "layer",
          filter: lineFilter,
          paint: { "line-color": "#1d4ed8", "line-width": 1.5 },
        });
        map.addLayer({
          id: "layer-point",
          type: "circle",
          source: "layer",
          filter: pointFilter,
          paint: {
            "circle-radius": 4,
            "circle-color": "#1d4ed8",
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1,
          },
        });
      }
    }

    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  });

  async function ensurePmtilesProtocol(): Promise<void> {
    if (pmtilesProtocolRegistered) return;
    const maplibregl = await import("maplibre-gl");
    const { Protocol } = await import("pmtiles");
    const protocol = new Protocol();
    maplibregl.addProtocol("pmtiles", protocol.tile);
    pmtilesProtocolRegistered = true;
  }

  function pcodedFillColor(
    domain: PcodedSetOpts["paintDomain"],
  ): unknown {
    if (!domain) {
      return "#94a3b8";
    }
    return [
      "case",
      ["==", ["feature-state", "value"], null],
      "#e5e7eb",
      [
        "interpolate",
        ["linear"],
        ["to-number", ["feature-state", "value"], -1e308],
        domain.min, "#f7fbff",
        domain.q1, "#c6dbef",
        domain.median, "#6baed6",
        domain.q3, "#2171b5",
        domain.max, "#08306b",
      ],
    ];
  }

  function pcodedSourceId(level: number): string {
    return `ocha-adm${level}`;
  }
  function pcodedSourceLayer(level: number): string {
    return `ocha_adm${level}`;
  }
  function pcodedFillLayerId(level: number): string {
    return `pcoded-fill-${level}`;
  }
  function pcodedLineLayerId(level: number): string {
    return `pcoded-line-${level}`;
  }

  function removePcodedLayersForLevel(level: number): void {
    if (!map) return;
    for (const id of [pcodedFillLayerId(level), pcodedLineLayerId(level)]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(pcodedSourceId(level))) map.removeSource(pcodedSourceId(level));
  }

  async function setPmtilesLayer(opts: PcodedSetOpts): Promise<void> {
    if (!map) return;
    // P-coded mode never wants the idle globe spin — the user is here to see data.
    stopSpin();
    await ensurePmtilesProtocol();
    if (!map) return;
    await new Promise<void>((resolve) => {
      if (!map) return resolve();
      if (map.isStyleLoaded()) resolve();
      else map.once("load", () => resolve());
    });
    if (!map) return;
    stopSpin();

    // Hide other levels.
    for (const lvl of [1, 2, 3, 4]) {
      if (lvl === opts.level) continue;
      removePcodedLayersForLevel(lvl);
    }

    const srcId = pcodedSourceId(opts.level);
    const fillId = pcodedFillLayerId(opts.level);
    const lineId = pcodedLineLayerId(opts.level);

    if (!map.getSource(srcId)) {
      map.addSource(srcId, {
        type: "vector",
        url: `pmtiles://${PMTILES_BASE}/ocha_adm${opts.level}.pmtiles`,
        promoteId: opts.pcodeProperty,
      });
    }

    const filter: FilterSpecification = opts.iso3
      ? (["==", ["get", "iso3"], opts.iso3] as unknown as FilterSpecification)
      : (["literal", true] as unknown as FilterSpecification);

    if (!map.getLayer(fillId)) {
      map.addLayer({
        id: fillId,
        type: "fill",
        source: srcId,
        "source-layer": pcodedSourceLayer(opts.level),
        filter,
        paint: {
          "fill-color": pcodedFillColor(opts.paintDomain) as unknown as string,
          "fill-opacity": 0.75,
        },
      });
    } else {
      map.setFilter(fillId, filter);
      map.setPaintProperty(
        fillId,
        "fill-color",
        pcodedFillColor(opts.paintDomain) as unknown as string,
      );
    }

    if (!map.getLayer(lineId)) {
      map.addLayer({
        id: lineId,
        type: "line",
        source: srcId,
        "source-layer": pcodedSourceLayer(opts.level),
        filter,
        paint: { "line-color": "#475569", "line-width": lineWidth as unknown as number },
      });
    } else {
      map.setFilter(lineId, filter);
    }

    // Apply feature state for the active values in rAF chunks.
    pcodedActiveLevel = opts.level;
    pcodedActivePcodeProperty = opts.pcodeProperty;

    // Reset any prior values for this source before re-applying.
    map.removeFeatureState({ source: srcId, sourceLayer: pcodedSourceLayer(opts.level) });

    const entries = Array.from(opts.values.entries());
    const CHUNK = 5000;
    let i = 0;
    return new Promise<void>((resolve) => {
      function step() {
        if (!map) return resolve();
        const end = Math.min(i + CHUNK, entries.length);
        for (; i < end; i++) {
          const [pcode, value] = entries[i];
          map.setFeatureState(
            {
              source: srcId,
              sourceLayer: pcodedSourceLayer(opts.level),
              id: pcode,
            },
            { value },
          );
        }
        if (i < entries.length) requestAnimationFrame(step);
        else resolve();
      }
      if (entries.length === 0) resolve();
      else requestAnimationFrame(step);
    });
  }

  function clearPmtilesLayer(): void {
    if (!map) return;
    for (const lvl of [1, 2, 3, 4]) removePcodedLayersForLevel(lvl);
    pcodedActiveLevel = null;
    pcodedActivePcodeProperty = null;
  }

  function fitToIso3(iso3: string): void {
    // Best-effort: use the rendered features once the source idles.
    if (!map || pcodedActiveLevel == null) return;
    const tryFit = () => {
      if (!map || pcodedActiveLevel == null) return;
      const srcId = pcodedSourceId(pcodedActiveLevel);
      if (!map.getSource(srcId)) return;
      const feats = map.querySourceFeatures(srcId, {
        sourceLayer: pcodedSourceLayer(pcodedActiveLevel),
        filter: ["==", ["get", "iso3"], iso3] as unknown as FilterSpecification,
      });
      if (feats.length === 0) return;
      let minLng = 180,
        minLat = 90,
        maxLng = -180,
        maxLat = -90;
      for (const f of feats) {
        const g = f.geometry;
        if (!g) continue;
        const walk = (coords: unknown) => {
          if (typeof coords === "number") return;
          if (Array.isArray(coords)) {
            if (typeof coords[0] === "number" && typeof coords[1] === "number") {
              const lng = coords[0] as number;
              const lat = coords[1] as number;
              if (lng < minLng) minLng = lng;
              if (lat < minLat) minLat = lat;
              if (lng > maxLng) maxLng = lng;
              if (lat > maxLat) maxLat = lat;
            } else {
              for (const c of coords) walk(c);
            }
          }
        };
        walk((g as { coordinates: unknown }).coordinates);
      }
      if (minLng <= maxLng && minLat <= maxLat) {
        stopSpin();
        map.fitBounds(
          [
            [minLng, minLat],
            [maxLng, maxLat],
          ],
          { padding: 40, animate: true },
        );
      }
    };
    if (map.isSourceLoaded(pcodedSourceId(pcodedActiveLevel))) {
      tryFit();
    } else {
      const handler = () => {
        if (!map || pcodedActiveLevel == null) {
          map?.off("idle", handler);
          return;
        }
        if (!map.isSourceLoaded(pcodedSourceId(pcodedActiveLevel))) return;
        map.off("idle", handler);
        tryFit();
      };
      map.on("idle", handler);
    }
  }

  function setHoverHandler(h: PcodedHoverHandler | null): void {
    pcodedHoverHandler = h;
  }

  function showPopup(lngLat: { lng: number; lat: number }, html: string): void {
    if (!map || !popup) return;
    popup.setLngLat(lngLat).setHTML(html).addTo(map);
  }

  function hidePopup(): void {
    popup?.remove();
  }

  onMount(async () => {
    if (!container) return;
    const maplibregl = await import("maplibre-gl");
    const style: StyleSpecification = await fetch(
      "https://tiles.openfreemap.org/styles/positron",
    ).then((r) => r.json());
    (style as unknown as { projection?: unknown }).projection = { type: "globe" };
    const size = Math.min(container.clientWidth, container.clientHeight);
    map = new maplibregl.Map({
      container,
      style,
      center: [20, 5],
      zoom: Math.log2((size * Math.PI) / 512),
      attributionControl: { compact: true },
    });

    map.once("load", () => {
      startSpin();
      map!.on("mousedown", stopSpin);
      map!.on("touchstart", stopSpin);
      map!.on("wheel", stopSpin);
    });

    popup = new maplibregl.Popup({ closeButton: true, closeOnClick: false, maxWidth: "320px" });

    map.on("click", (e) => {
      if (!map) return;
      const geodataLayers = ["layer-fill", "layer-poly-line", "layer-line", "layer-point"].filter(
        (id) => map!.getLayer(id),
      );
      const pcodedLayers = pcodedActiveLevel != null
        ? [pcodedFillLayerId(pcodedActiveLevel)].filter((id) => map!.getLayer(id))
        : [];
      // Pcoded-first: if a pcoded layer is active, prefer it.
      if (pcodedLayers.length > 0 && pcodedHoverHandler) {
        const features = map.queryRenderedFeatures(e.point, { layers: pcodedLayers });
        if (features.length > 0) {
          const f = features[0];
          const prop = pcodedActivePcodeProperty
            ? (f.properties?.[pcodedActivePcodeProperty] as string | undefined)
            : undefined;
          const pcode = prop ? String(prop).toUpperCase() : null;
          pcodedHoverHandler(pcode, { lng: e.lngLat.lng, lat: e.lngLat.lat });
          return;
        }
      }
      if (geodataLayers.length === 0) {
        popup?.remove();
        return;
      }
      const features = map.queryRenderedFeatures(e.point, { layers: geodataLayers });
      if (!features.length) {
        popup?.remove();
        return;
      }
      const f = features[0];
      const html = renderPropsHtml(f.properties ?? {});
      popup?.setLngLat(e.lngLat).setHTML(html).addTo(map);
    });

    map.on("mousemove", (e) => {
      if (!map) return;
      const ids: string[] = [];
      if (pcodedActiveLevel != null) {
        const id = pcodedFillLayerId(pcodedActiveLevel);
        if (map.getLayer(id)) ids.push(id);
      }
      for (const id of ["layer-fill", "layer-line", "layer-point"]) {
        if (map.getLayer(id)) ids.push(id);
      }
      if (!ids.length) return;
      const features = map.queryRenderedFeatures(e.point, { layers: ids });
      map.getCanvas().style.cursor = features.length ? "pointer" : "";
    });

    registerClear?.(() => {
      popup?.remove();
      if (!map) return;
      const layers = ["layer-fill", "layer-poly-line", "layer-line", "layer-point"];
      for (const layer of layers) {
        if (map.getLayer(layer)) map.removeLayer(layer);
      }
      if (map.getSource("layer")) map.removeSource("layer");
    });

    registerPcodedApi?.({
      setPmtilesLayer,
      clearPmtilesLayer,
      setHoverHandler,
      showPopup,
      hidePopup,
      fitToIso3,
    });
  });

  function renderPropsHtml(props: Record<string, unknown>): string {
    const entries = Object.entries(props).filter(([k]) => k !== "fid");
    if (!entries.length) return `<div class="popup-empty">No attributes</div>`;
    const rows = entries
      .slice(0, 30)
      .map(([k, v]) => {
        const val = v === null || v === undefined ? "" : String(v);
        return `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(val)}</td></tr>`;
      })
      .join("");
    const truncated = entries.length > 30 ? `<div class="popup-trunc">+ ${entries.length - 30} more</div>` : "";
    return `<table class="popup-table">${rows}</table>${truncated}`;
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

  onDestroy(() => {
    stopSpin();
    popup?.remove();
    map?.remove();
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  });
</script>

<div bind:this={container} class="map"></div>

<style>
  .map {
    width: 100%;
    height: 100%;
  }
  :global(.popup-table) {
    border-collapse: collapse;
    font-size: 12px;
    max-width: 300px;
  }
  :global(.popup-table th) {
    text-align: left;
    padding: 2px 8px 2px 0;
    color: #6b7280;
    font-weight: 500;
    vertical-align: top;
    white-space: nowrap;
  }
  :global(.popup-table td) {
    padding: 2px 0;
    word-break: break-word;
  }
  :global(.popup-trunc) {
    font-size: 11px;
    color: #9ca3af;
    margin-top: 4px;
  }
  :global(.popup-empty) {
    font-size: 12px;
    color: #9ca3af;
  }
</style>
