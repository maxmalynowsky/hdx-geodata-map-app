/**
 * URL <-> reactive state sync. The single source of truth is the current
 * window.location.search; on mount we hydrate state from it, and any state
 * change writes back via history.replaceState. Listens to popstate so
 * browser back/forward updates the view.
 */

export type AppMode = "geodata" | "pcoded";

class UrlState {
  mode = $state<AppMode>("geodata");

  // Geodata mode
  resourceId = $state<string | null>(null);
  query = $state<string>("");
  org = $state<string[]>([]);
  country = $state<string[]>([]);
  format = $state<string[]>([]);
  layer = $state<string | null>(null);

  // P-coded mode
  pcodedResource = $state<string | null>(null);
  pcodedQuery = $state<string>("");
  pcodedOrg = $state<string[]>([]);
  pcodedCountry = $state<string[]>([]);
  pcodedFormat = $state<string[]>([]);
  pcodedColumn = $state<string | null>(null);
  adminLevel = $state<number | null>(null);

  private hydrated = false;
  private writingFromState = false;

  hydrateFromLocation(): void {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const m = sp.get("mode");
    this.mode = m === "pcoded" ? "pcoded" : "geodata";

    this.resourceId = sp.get("resource");
    this.query = sp.get("q") ?? "";
    this.org = csv(sp.get("org"));
    this.country = csv(sp.get("country"));
    this.format = csv(sp.get("format"));
    this.layer = sp.get("layer");

    this.pcodedResource = sp.get("presource");
    this.pcodedQuery = sp.get("pq") ?? "";
    this.pcodedOrg = csv(sp.get("porg"));
    this.pcodedCountry = csv(sp.get("pcountry"));
    this.pcodedFormat = csv(sp.get("pformat"));
    this.pcodedColumn = sp.get("pcol");
    const adm = sp.get("adm");
    this.adminLevel = adm && /^[1-4]$/.test(adm) ? Number(adm) : null;

    this.hydrated = true;

    window.addEventListener("popstate", () => {
      this.writingFromState = true;
      try {
        this.hydrateFromLocation();
      } finally {
        this.writingFromState = false;
      }
    });
  }

  writeToLocation(): void {
    if (!this.hydrated || this.writingFromState || typeof window === "undefined") return;
    const sp = new URLSearchParams();
    if (this.mode !== "geodata") sp.set("mode", this.mode);

    if (this.resourceId) sp.set("resource", this.resourceId);
    if (this.query) sp.set("q", this.query);
    if (this.org.length) sp.set("org", this.org.join(","));
    if (this.country.length) sp.set("country", this.country.join(","));
    if (this.format.length) sp.set("format", this.format.join(","));
    if (this.layer) sp.set("layer", this.layer);

    if (this.pcodedResource) sp.set("presource", this.pcodedResource);
    if (this.pcodedQuery) sp.set("pq", this.pcodedQuery);
    if (this.pcodedOrg.length) sp.set("porg", this.pcodedOrg.join(","));
    if (this.pcodedCountry.length) sp.set("pcountry", this.pcodedCountry.join(","));
    if (this.pcodedFormat.length) sp.set("pformat", this.pcodedFormat.join(","));
    if (this.pcodedColumn) sp.set("pcol", this.pcodedColumn);
    if (this.adminLevel != null) sp.set("adm", String(this.adminLevel));

    const qs = sp.toString();
    const next = qs ? `?${qs}` : window.location.pathname;
    if (next !== window.location.search && next !== window.location.pathname + window.location.search) {
      window.history.replaceState(null, "", next);
    }
  }

  toggle(field: "org" | "country" | "format" | "pcodedOrg" | "pcodedCountry" | "pcodedFormat", value: string): void {
    const list = this[field];
    const idx = list.indexOf(value);
    if (idx === -1) this[field] = [...list, value];
    else this[field] = list.filter((v) => v !== value);
  }
}

function csv(s: string | null): string[] {
  if (!s) return [];
  return s.split(",").map((v) => v.trim()).filter(Boolean);
}

export const urlState = new UrlState();
