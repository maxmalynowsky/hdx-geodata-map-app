import { unzip } from "fflate";
import type { OpfsRegistered } from "../db/loader";
import { SHP_EXTS, SINGLE_EXTS } from "../db/loader";
import { detectFormat, safeFilename } from "./formats";
import type { CkanResource } from "./types";

// Hosts that serve Access-Control-Allow-Origin: * for resource downloads.
// Verified during research. Everything else routes through /api/proxy.
const CORS_OPEN_HOSTS = [
  /(^|\.)production-raw-data-api\.s3\.amazonaws\.com$/i,
  /(^|\.)s3\.dualstack\.us-east-1\.amazonaws\.com$/i,
];

export function proxyUrl(url: string): string {
  try {
    const u = new URL(url);
    if (CORS_OPEN_HOSTS.some((re) => re.test(u.hostname))) return url;
  } catch {
    // Fall through to proxy.
  }
  return `/api/proxy?url=${encodeURIComponent(url)}`;
}

// Lazily generated to avoid module-scope randomness (Cloudflare Workers
// prerender runtime forbids it).
let sessionDirName: string | null = null;
let sessionDirHandle: FileSystemDirectoryHandle | null = null;

function getSessionDirName(): string {
  if (sessionDirName) return sessionDirName;
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  sessionDirName = `__hdx_session_${id}`;
  return sessionDirName;
}

export async function getSessionDir(): Promise<FileSystemDirectoryHandle> {
  if (sessionDirHandle) return sessionDirHandle;
  const name = getSessionDirName();
  const root = await navigator.storage.getDirectory();
  sessionDirHandle = await root.getDirectoryHandle(name, { create: true });
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", () => {
      navigator.storage
        ?.getDirectory()
        .then((r) => r.removeEntry(name, { recursive: true }))
        .catch(() => {});
    });
  }
  return sessionDirHandle;
}

export async function clearSessionDownloads(): Promise<void> {
  if (!sessionDirName) return;
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(sessionDirName, { recursive: true });
  } catch {
    // not present — fine
  }
  sessionDirHandle = null;
  sessionDirName = null;
}

export interface DownloadProgress {
  loaded: number;
  total: number | null;
}

/**
 * Stream an HDX resource into a session-scoped OPFS subdir.
 * Returns the OPFS handle. Bytes never materialize in JS heap thanks to
 * pipeTo(WritableStream).
 */
export async function streamToOpfs(
  url: string,
  filename: string,
  onProgress?: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<FileSystemFileHandle> {
  const dir = await getSessionDir();
  const fileHandle = await dir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();

  const res = await fetch(proxyUrl(url), { signal });
  if (!res.ok || !res.body) {
    await writable.abort(`HTTP ${res.status}`).catch(() => {});
    throw new Error(`Download failed: ${res.status} ${res.statusText}`);
  }
  const totalHeader = res.headers.get("content-length");
  const total = totalHeader ? Number(totalHeader) : null;
  let loaded = 0;

  const progressStream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      if (onProgress) onProgress({ loaded, total });
      controller.enqueue(chunk);
    },
  });

  await res.body.pipeThrough(progressStream).pipeTo(writable, { signal });
  return fileHandle;
}

export interface PreparedResource {
  /** OPFS handles to register for DuckDB ST_Read. Multiple entries for shapefiles. */
  registered: OpfsRegistered[];
}

const ALL_LOAD_EXTS = new Set([...SINGLE_EXTS, ...SHP_EXTS]);

function lowerExt(name: string): string {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i).toLowerCase();
}

/**
 * Download a resource into OPFS and prepare DuckDB-loadable handles.
 * - Streams the file to a session-scoped OPFS subdir.
 * - For zip resources, unzips into the same dir and returns handles for
 *   companion files (shapefile components or whatever the zip contained).
 */
export async function downloadAndPrepare(
  resource: CkanResource,
  onProgress?: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<PreparedResource> {
  const fmt = detectFormat(resource);
  const baseName = safeFilename(resource.name, resource.id);
  const downloadName = `${baseName}${fmt.ext}`;
  const sourceUrl = resource.download_url ?? resource.url;

  const handle = await streamToOpfs(sourceUrl, downloadName, onProgress, signal);

  const isZip = fmt.likelyZipped || downloadName.toLowerCase().endsWith(".zip");
  if (!isZip) {
    return { registered: [{ name: downloadName, handle }] };
  }

  // Unzip into the same OPFS directory. Use unzipSync via callback API on the
  // already-on-disk bytes. (TODO: stream-unzip when fflate ships streaming
  // OPFS adapters.)
  const file = await handle.getFile();
  const data = new Uint8Array(await file.arrayBuffer());
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(data, (err, result) => (err ? reject(err) : resolve(result)));
  });

  const dir = await getSessionDir();
  const registered: OpfsRegistered[] = [];
  for (const [path, bytes] of Object.entries(entries)) {
    if (path.startsWith("__MACOSX/") || bytes.length === 0) continue;
    const inner = path.split("/").pop()!;
    const ext = lowerExt(inner);
    if (!ALL_LOAD_EXTS.has(ext)) continue;
    // Namespace by full zip path so nested-but-same-basename entries (e.g.
    // admin0/foo.shp + admin1/foo.shp) don't clobber each other in OPFS or
    // misalign shapefile companions.
    const flatName = path.replace(/\//g, "__");
    const child = await dir.getFileHandle(flatName, { create: true });
    const w = await child.createWritable();
    // Copy into a fresh ArrayBuffer to avoid SharedArrayBuffer/BlobPart typing issues.
    const ab = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ab).set(bytes);
    await w.write(ab);
    await w.close();
    registered.push({ name: flatName, handle: child, displayName: path });
  }
  if (registered.length === 0) {
    throw new Error("Zip contained no supported geodata files (looked for .shp/.geojson/.gpkg/.fgb/.kml/.gml/.gpx/.parquet).");
  }
  return { registered };
}
