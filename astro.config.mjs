import cloudflare from "@astrojs/cloudflare";
import svelte from "@astrojs/svelte";
import { defineConfig } from "astro/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  output: "server",
  adapter: cloudflare(),
  integrations: [svelte()],
  vite: {
    resolve: {
      alias: {
        $lib: fileURLToPath(new URL("./src/lib", import.meta.url)),
      },
    },
    plugins: [
      {
        // Astro 6 + Cloudflare adapter doesn't honor `vite.server.headers` for SSR
        // responses, so we set COOP/COEP via a connect middleware. Mirrors public/_headers
        // for parity with the Cloudflare Pages production deploy.
        name: "coop-coep-dev-headers",
        configureServer(server) {
          server.middlewares.use((_req, res, next) => {
            res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
            res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
            next();
          });
        },
      },
    ],
    optimizeDeps: {
      exclude: ["@duckdb/duckdb-wasm"],
    },
    build: {
      cssCodeSplit: false,
    },
  },
});
