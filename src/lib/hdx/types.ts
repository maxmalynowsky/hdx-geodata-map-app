export interface CkanResource {
  id: string;
  package_id: string;
  name: string;
  description?: string;
  format: string;
  size: number | null;
  url: string;
  download_url?: string;
  mimetype: string | null;
  last_modified: string | null;
  url_type?: string | null;
}

export interface CkanGroup {
  name: string;
  display_name: string;
  title?: string;
}

export interface CkanTag {
  name: string;
  display_name?: string;
  vocabulary_id?: string | null;
}

export interface CkanOrganization {
  name: string;
  title: string;
  image_url?: string;
}

export interface CkanDataset {
  id: string;
  name: string;
  title: string;
  notes?: string;
  organization: CkanOrganization | null;
  groups: CkanGroup[];
  tags: CkanTag[];
  resources: CkanResource[];
  num_resources: number;
  metadata_modified: string;
  dataset_date?: string;
  license_title?: string | null;
  total_res_downloads?: number;
}

export interface FacetEntry {
  name: string;
  display_name: string;
  count: number;
}

export interface SearchFacets {
  organization?: FacetEntry[];
  groups?: FacetEntry[];
  res_format?: FacetEntry[];
  license_id?: FacetEntry[];
}

export interface SearchResponse {
  count: number;
  results: CkanDataset[];
  facets: SearchFacets;
}

export interface SearchOptions {
  q?: string;
  start?: number;
  rows?: number;
  /** Additional fq filters to AND with `has_geodata:true`. */
  fq?: string[];
  /** Whether to request facet counts. */
  withFacets?: boolean;
}
