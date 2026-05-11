<script lang="ts">
  import type {
    FilterSpecification,
    GeoJSONSource,
    Map as MaplibreMap,
    Popup as MaplibrePopup,
  } from "maplibre-gl";
  import "maplibre-gl/dist/maplibre-gl.css";
  import { onDestroy, onMount } from "svelte";

  let {
    geojson = null,
    bounds = null,
    registerClear = undefined,
  }: {
    geojson?: string | null;
    bounds?: [number, number, number, number] | null;
    registerClear?: (fn: () => void) => void;
  } = $props();

  let container: HTMLDivElement | undefined;
  let map: MaplibreMap | undefined;
  let popup: MaplibrePopup | undefined;
  let blobUrl: string | undefined;
  let spinning = false;
  let animFrame: number | undefined;
  let lastTime: number | undefined;
  const SPIN_SPEED = 6;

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
    spinning = true;
    lastTime = undefined;
    animFrame = requestAnimationFrame(spinStep);
  }

  function stopSpin() {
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

  onMount(async () => {
    if (!container) return;
    const maplibregl = await import("maplibre-gl");
    const style = await fetch("https://tiles.openfreemap.org/styles/positron").then((r) =>
      r.json(),
    );
    style.projection = { type: "globe" };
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
      const features = map.queryRenderedFeatures(e.point, {
        layers: ["layer-fill", "layer-poly-line", "layer-line", "layer-point"].filter((id) =>
          map!.getLayer(id),
        ),
      });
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
      const layers = ["layer-fill", "layer-line", "layer-point"].filter((id) =>
        map!.getLayer(id),
      );
      if (!layers.length) return;
      const features = map.queryRenderedFeatures(e.point, { layers });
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
