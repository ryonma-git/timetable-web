import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Plugin, ResolvedConfig } from "vite";

const INFO_FILES = ["phone.html", "about.html", "privacy.html", "terms.html", "info.css"];
const PUBLIC_FILES = [...INFO_FILES, "404.html", "manifest.json", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "favicon-32.png",
  "fonts/NotoSansJP-Regular.ttf", "fonts/NotoSansJP-OFL.txt", "fonts/README.md"];
const SAMPLE_FILES = ["homeroom", "single", "multi", "senka", "ab"].map(name => `samples/sample_${name}.timetable`);
const escapeAttribute = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function releaseBuildPlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "timetable-release-build",
    configResolved(value) { config = value; },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        const endpoint = config.env.VITE_ANALYTICS_ENDPOINT;
        const website = config.env.VITE_ANALYTICS_WEBSITE_ID;
        const analytics = endpoint && website ? `<script defer src="${escapeAttribute(endpoint.replace(/\/$/, ""))}/umami" data-website-id="${escapeAttribute(website)}"></script>` : "";
        const registration = config.command === "build" ? `<script>
          if ('serviceWorker' in navigator) window.addEventListener('load', function() {
            const updateStatus = function(status) {
              window.timetableOfflineStatus = status;
              window.dispatchEvent(new CustomEvent('timetable-offline-status', { detail: status }));
            };
            navigator.serviceWorker.register(${JSON.stringify(`${config.base}sw.js`)}, { updateViaCache: 'none' }).then(function(registration) {
              if (registration.waiting) updateStatus('update-available');
              registration.addEventListener('updatefound', function() {
                const worker = registration.installing;
                if (worker) worker.addEventListener('statechange', function() {
                  if (worker.state === 'installed' && navigator.serviceWorker.controller) updateStatus('update-available');
                  if (worker.state === 'redundant') updateStatus('error');
                });
              });
              navigator.serviceWorker.ready.then(function() {
                if (window.timetableOfflineStatus !== 'update-available') updateStatus('ready');
              });
            }).catch(function() { updateStatus('error'); });
          });
        </script>` : "";
        return html.replace("<!-- TIMETABLE_ANALYTICS -->", analytics).replace("<!-- TIMETABLE_PWA_REGISTRATION -->", registration);
      },
    },
    async closeBundle() {
      if (config.command !== "build") return;
      const out = path.resolve(config.root, config.build.outDir);
      const publicDir = path.resolve(config.root, "public");
      const copy = async (name: string) => {
        await fs.mkdir(path.dirname(path.join(out, name)), { recursive: true });
        await fs.copyFile(path.join(publicDir, name), path.join(out, name));
      };
      // Public copy is disabled. Only this allowlist may enter a distribution.
      await Promise.all([...PUBLIC_FILES, ...SAMPLE_FILES].map(copy));
      const catalogPath = "templates/teaching/index.json";
      const index = JSON.parse(await fs.readFile(path.join(publicDir, catalogPath), "utf8"));
      const guest = config.env.VITE_DISTRIBUTION === "guest";
      if (guest) {
        index.templates = index.templates.filter((entry: { sourceKind?: string }) => entry.sourceKind === "builtin");
        const sources = new Set(index.templates.map((entry: { source: string }) => entry.source));
        index.sources = index.sources.filter((source: { id: string }) => sources.has(source.id));
      }
      await fs.mkdir(path.join(out, "templates/teaching"), { recursive: true });
      await fs.writeFile(path.join(out, catalogPath), JSON.stringify(index, null, 2) + "\n");
      await Promise.all(index.templates.map((entry: { file: string }) => {
        if (path.basename(entry.file) !== entry.file || !entry.file.endsWith(".json")) throw new Error("Unsafe template filename");
        return copy(`templates/teaching/${entry.file}`);
      }));

      const html = await fs.readFile(path.join(out, "index.html"));
      const assetNames = (await fs.readdir(path.join(out, "assets"))).sort().map(name => `assets/${name}`);
      const onDemand = assetNames.filter(name => /^assets\/browserQwen\.worker-.*\.js$/.test(name));
      const core = [...assetNames.filter(name => !onDemand.includes(name)), ...INFO_FILES, "manifest.json", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "favicon-32.png", "fonts/NotoSansJP-Regular.ttf"];
      const digest = createHash("sha256").update(html).update(guest ? "guest" : "standard").update(JSON.stringify(index));
      const worker = await fs.readFile(path.join(publicDir, "sw.js"), "utf8");
      digest.update(worker);
      for (const name of [...core, ...onDemand]) digest.update(name).update(await fs.readFile(path.join(out, name)));
      const buildId = digest.digest("hex").slice(0, 20);
      const shell = `app-shell-${buildId}.html`;
      await fs.writeFile(path.join(out, shell), html);
      const manifest = { buildId, shell, assets: [shell, ...core], onDemand };
      await fs.writeFile(path.join(out, "sw.js"), `self.__TIMETABLE_PRECACHE = ${JSON.stringify(manifest)};\n${worker}`);
      await fs.writeFile(path.join(out, "release-manifest.json"), JSON.stringify({ buildId, distribution: guest ? "guest" : "standard", offlineAssets: manifest.assets, onDemandAssets: onDemand, templateCount: index.templates.length }, null, 2) + "\n");
    },
  };
}
