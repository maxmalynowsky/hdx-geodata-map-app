import type {
  CkanDataset,
  CkanResource,
  FacetEntry,
  SearchFacets,
  SearchOptions,
  SearchResponse,
} from "./types";

const HDX_BASE = "https://data.humdata.org";

interface CkanEnvelope<T> {
  success: boolean;
  result: T;
  error?: { message?: string; __type?: string };
}

async function ckanGet<T>(action: string, params: Record<string, string | number | undefined>): Promise<T> {
  const url = new URL(`${HDX_BASE}/api/3/action/${action}`);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`HDX ${action} returned ${res.status} ${res.statusText}`);
  }
  const env = (await res.json()) as CkanEnvelope<T>;
  if (!env.success) {
    throw new Error(env.error?.message ?? `HDX ${action} failed`);
  }
  return env.result;
}

export async function getResource(id: string): Promise<CkanResource> {
  return ckanGet<CkanResource>("resource_show", { id });
}

export async function getDataset(id: string): Promise<CkanDataset> {
  return ckanGet<CkanDataset>("package_show", { id });
}

interface RawSearchResult {
  count: number;
  results: CkanDataset[];
  search_facets?: Record<
    string,
    { title: string; items: Array<{ name: string; display_name: string; count: number }> }
  >;
}

const FACET_FIELDS = ["organization", "groups", "res_format", "license_id"] as const;
type FacetField = (typeof FACET_FIELDS)[number];

export async function searchDatasets(opts: SearchOptions = {}): Promise<SearchResponse> {
  const baseFq = opts.filter === "pcoded" ? "res_extras_p_coded:true" : "has_geodata:true";
  const fq = [baseFq, ...(opts.fq ?? [])].join(" AND ");
  const params: Record<string, string | number | undefined> = {
    q: opts.q ?? "",
    fq,
    start: opts.start ?? 0,
    rows: opts.rows ?? 25,
  };
  if (opts.withFacets) {
    params.facet = "true";
    params["facet.field"] = JSON.stringify(FACET_FIELDS);
    params["facet.limit"] = 25;
  }

  const raw = await ckanGet<RawSearchResult>("package_search", params);
  const facets: SearchFacets = {};
  if (raw.search_facets) {
    for (const field of FACET_FIELDS) {
      const f = raw.search_facets[field];
      if (f && Array.isArray(f.items)) {
        facets[field as FacetField] = f.items.map<FacetEntry>((it) => ({
          name: it.name,
          display_name: it.display_name,
          count: it.count,
        }));
      }
    }
  }

  return { count: raw.count, results: raw.results, facets };
}
