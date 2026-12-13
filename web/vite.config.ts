import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const certDir = path.resolve(__dirname, '.certs');
const keyPath = path.join(certDir, 'key.pem');
const certPath = path.join(certDir, 'cert.pem');
const hasCert = fs.existsSync(keyPath) && fs.existsSync(certPath);
const screenshotsOutDir = path.resolve(__dirname, '..', 'docs', 'screenshots');

function devScreenshotSaverPlugin(): Plugin {
  return {
    name: 'sistars-dev-screenshot-saver',
    configureServer(server) {
      server.middlewares.use('/__dev/screenshots-meta', (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        try {
          const files: Record<string, { mtimeMs: number; bytes: number }> = {};
          if (fs.existsSync(screenshotsOutDir)) {
            for (const entry of fs.readdirSync(screenshotsOutDir)) {
              const lower = entry.toLowerCase();
              if (!lower.endsWith('.png') && !lower.endsWith('.webp')) continue;
              const st = fs.statSync(path.join(screenshotsOutDir, entry));
              if (!st.isFile()) continue;
              const pngKey = lower.endsWith('.webp') ? `${entry.slice(0, -5)}.png` : entry;
              const prev = files[pngKey];
              if (!prev || st.mtimeMs > prev.mtimeMs) {
                files[pngKey] = { mtimeMs: Math.round(st.mtimeMs), bytes: st.size };
              }
            }
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, files }));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      });

      server.middlewares.use('/__dev/save-screenshot', (req, res, next) => {
        if (req.method !== 'POST') {
          next();
          return;
        }
        const url = new URL(req.url ?? '/', 'http://localhost');
        const name = url.searchParams.get('name') ?? '';
        if (!/^[a-z0-9][a-z0-9._-]*\.png$/i.test(name)) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Invalid screenshot filename' }));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        const MAX_BYTES = 25 * 1024 * 1024;
        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= MAX_BYTES) chunks.push(chunk);
        });
        req.on('end', () => {
          if (total === 0 || total > MAX_BYTES) {
            res.statusCode = 413;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: 'Invalid payload size' }));
            return;
          }
          try {
            fs.mkdirSync(screenshotsOutDir, { recursive: true });
            const outPath = path.join(screenshotsOutDir, name);
            fs.writeFileSync(outPath, Buffer.concat(chunks));
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                ok: true,
                path: `docs/screenshots/${name}`,
                bytes: total,
              }),
            );
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: String(err) }));
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [devScreenshotSaverPlugin()],
  server: {
    port: 5173,
    open: false,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
        changeOrigin: true,
      },
      '/openapi.json': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
      '/mcp': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
      '/health': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
    ...(hasCert
      ? {
          https: {
            key: fs.readFileSync(keyPath),
            cert: fs.readFileSync(certPath),
          },
        }
      : {}),
  },
  build: {
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
});
