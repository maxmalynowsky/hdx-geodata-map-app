import type { APIRoute } from "astro";

export const prerender = false;

// Hostnames we'll proxy. Narrow allowlist prevents the endpoint becoming a
// general-purpose open proxy. Suffix match: `host` or any subdomain of `host`.
const ALLOWED_HOSTS: string[] = [
  "humdata.org",
  "amazonaws.com",
  "fews.net",
  "icpac.net",
  "unep-wcmc.org",
  "arcgis.com",
];

function isAllowed(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return ALLOWED_HOSTS.some((suffix) => h === suffix || h.endsWith("." + suffix));
}

const FORWARD_HEADERS = [
  "content-type",
  "content-length",
  "content-disposition",
  "last-modified",
  "etag",
  "accept-ranges",
  "content-range",
];

async function handle(request: Request, method: "GET" | "HEAD"): Promise<Response> {
  const url = new URL(request.url);
  const target = url.searchParams.get("url");
  if (!target) return new Response("Missing ?url= parameter", { status: 400 });

  let targetUrl: URL;
  try {
    targetUrl = new URL(target);
  } catch {
    return new Response("Invalid url", { status: 400 });
  }
  if (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") {
    return new Response("Unsupported protocol", { status: 400 });
  }
  if (!isAllowed(targetUrl.hostname)) {
    return new Response(`Host not allowed: ${targetUrl.hostname}`, { status: 403 });
  }

  // Forward Range so the browser can stream / resume.
  const reqHeaders: Record<string, string> = {
    "User-Agent": "hdx-geodata-map/0.1 (+https://github.com/OCHA-DAP/hdx-geodata-map)",
  };
  const range = request.headers.get("range");
  if (range) reqHeaders.Range = range;

  const upstream = await fetch(targetUrl.toString(), {
    method,
    headers: reqHeaders,
    redirect: "follow",
  });

  const headers = new Headers();
  for (const k of FORWARD_HEADERS) {
    const v = upstream.headers.get(k);
    if (v) headers.set(k, v);
  }
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  headers.set("Cache-Control", "public, max-age=300");

  return new Response(method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}

export const GET: APIRoute = async ({ request }) => handle(request, "GET");
export const HEAD: APIRoute = async ({ request }) => handle(request, "HEAD");

export const OPTIONS: APIRoute = async () =>
  new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Range",
      "Access-Control-Expose-Headers": FORWARD_HEADERS.join(", "),
    },
  });
