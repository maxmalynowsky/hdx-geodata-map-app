# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` — Astro dev server (uses Cloudflare adapter; serves the SPA + the `/api/proxy` route).
- `npm run build` — production build (Cloudflare Pages output).
- `npm run preview` — preview the built site.
- `npm run check` — `astro check` (Svelte + TS type-checking). There is no separate test or lint script.

Dev requires the COOP/COEP headers configured in `astro.config.mjs` and mirrored in `public/_headers` for production — DuckDB-WASM uses `SharedArrayBuffer` and OPFS handles, both of which need a cross-origin isolated context. COEP is `credentialless` (not `require-corp`) so cross-origin subresources don't need a `Cross-Origin-Resource-Policy` header to load; `credentialless` still grants `crossOriginIsolated`, so SharedArrayBuffer remains available. In dev the headers are applied via a Vite `configureServer` middleware in `astro.config.mjs` because `vite.server.headers` is not honored by Astro 6 SSR responses under the Cloudflare adapter.

## UI verification

For visual checks against the dev server use `playwright-cli` (Microsoft's coding-agent CLI, installed via Homebrew — `brew install playwright-cli`). It drives the system Google Chrome by default (Chrome installed via `brew install --cask google-chrome`).

Typical flow:

```bash
npm run dev &                                         # wait for "Local " in output
playwright-cli open http://localhost:PORT/
playwright-cli resize 1440 900
playwright-cli screenshot --filename=/tmp/check.png   # flag is --filename, NOT --path
# interact: mousemove X Y, mousewheel 0 N, click <ref>, fill <ref> <text>, snapshot
playwright-cli close
```

Sessions persist between commands until `close`. Snapshot/console artifacts are written to `./.playwright-cli/` in CWD (gitignored). To drive a different engine (e.g. for browser-specific bug repro) pass `--browser=firefox|webkit|msedge` to `open` — first-time use needs `playwright-cli install-browser <name>`.

## Architecture

Single-page Astro app rendered fully client-side from `src/pages/index.astro` (which mounts `App.svelte` with `client:only="svelte"`). The page itself is `prerender = true`; the only server-rendered route is `src/pages/api/proxy.ts`. The intended deploy target is Cloudflare Pages (`output: "server"`, `@astrojs/cloudflare`).

### Load pipeline (`App.svelte` orchestrates)

`urlState.resourceId` is the trigger. When it changes and DuckDB is ready, `runLoad(id)`:

1. Fetches resource + dataset metadata from HDX CKAN (`src/lib/hdx/ckan.ts`).
2. `detectFormat` decides whether the resource is previewable (`src/lib/hdx/formats.ts`).
3. `downloadAndPrepare` streams the file into a session-scoped OPFS directory via `pipeTo(WritableStream)` so bytes never materialize in JS heap; if zipped, unzips with `fflate` into the same dir and registers each component (`src/lib/hdx/download.ts`).
4. `loadFromOpfsHandles` registers OPFS handles with DuckDB-WASM (`BROWSER_FSACCESS` protocol) and runs `ST_Read` (or `read_parquet` for GeoParquet, with a GeoParquet "geo" metadata key strip to avoid a spatial-extension parse error), producing two tables: `layer_01` (fid, geom in EPSG:4326) and `layer_attr` (everything else). See `src/lib/db/loader.ts`.
5. `buildJoinedGeoJSON` materializes a `FeatureCollection` string + bbox for MapLibre (`src/lib/db/serialize.ts`).

Loads are cancelable via an `activeLoadToken` counter — any token mismatch short-circuits state writes so a stale fetch can't clobber a newer one.

### DuckDB-WASM session model (`src/lib/db/duckdb.svelte.ts`)

Two OPFS-backed DuckDB files per session, both name-randomized and unlinked on `beforeunload`:

- A primary DB opened on `opfs://` so `shouldOPFSFileHandling()` returns true (required for the GDAL/GPKG export path).
- A second file `ATTACH`'d as schema `hdx` with `STORAGE_VERSION 'v1.5.0'` (needed for CRS-tagged `GEOMETRY` columns). `USE hdx` is set, so subsequent `CREATE TABLE`s land there.

The spatial extension is loaded (`LOAD spatial`, falling back to `INSTALL`). `geometry_always_xy = true` and `threads = 1` are set. If spatial is unavailable, the app continues but GDAL exports are disabled.

### Export pipeline (`src/lib/db/export.ts`)

GDAL drivers are discovered at runtime via `SELECT short_name FROM ST_Drivers() WHERE can_create` and intersected with a curated `KNOWN_DRIVERS` table. Each export joins `layer_01` with `layer_attr` on `fid`, casting incompatible column types (`BLOB`, `HUGEINT`, `STRUCT`, `MAP`, arrays) to `VARCHAR`. Shapefile export writes the five companion files via `BROWSER_FSACCESS` handles, then `fflate`-zips them.

### `/api/proxy` (`src/pages/api/proxy.ts`)

CORS shim for HDX resource hosts that don't serve `Access-Control-Allow-Origin: *`. Suffix-matched allowlist, forwards `Range` for streaming, no auth. `download.ts` skips the proxy for known-CORS-open hosts (S3 buckets in `CORS_OPEN_HOSTS`).

### State

- `urlState` (`src/lib/state/url.svelte.ts`) — single source of truth, mirrored to `window.location.search` via `history.replaceState`; `popstate` re-hydrates. `App.svelte` has one `$effect` that writes URL whenever any tracked field changes.
- `duckdbState` — a Svelte 5 class instance with `$state` fields, exported as a singleton.

### Svelte 5 runes

`svelte.config.js` opts every file outside `node_modules` into runes mode unconditionally. New components should use runes (`$state`, `$effect`, `$props`) — there is no legacy reactivity in this codebase.

## HDX CKAN gotchas

- The search filter for geodata datasets is `has_geodata:true` (this codebase uses it; the older `ext_geodata=1` shown on data.humdata.org URLs is a different field).
- `/api/3/action/*` is CORS-open, so metadata calls don't go through the proxy. Resource download hosts mostly are not — that's what `/api/proxy` exists for.

## Reference

`/Users/computer/fieldmaps/edge-matcher` (on this machine) is the pattern source for the DuckDB load + GDAL export pipeline. When in doubt about a SQL choice (geom expressions, schema discovery, table layout), check there first.
