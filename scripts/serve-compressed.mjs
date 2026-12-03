// scripts/serve-compressed.mjs — serveur statique minimal pour mesurer la perf
// dans des conditions proches de la production (GitHub Pages compresse le texte).
//
//   node scripts/serve-compressed.mjs <dossier dist> <port>
//
// Compression brotli à la volée des fichiers texte (js, css, html, json, svg,
// wasm). Aucune réécriture d'URL : /os.html est servi tel quel.
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

const [dir = 'dist', port = '5000'] = process.argv.slice(2)
const ROOT = resolve(dir)
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf', '.ico': 'image/x-icon',
  '.xml': 'application/xml', '.txt': 'text/plain',
}
const COMPRESS = new Set(['.html', '.js', '.css', '.json', '.svg', '.wasm', '.xml', '.txt'])
const cache = new Map()

createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    if (path.endsWith('/')) path += 'index.html'
    const file = normalize(join(ROOT, path))
    if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return }
    if (!(await stat(file)).isFile()) throw new Error('not a file')
    const ext = extname(file).toLowerCase()
    let body = await readFile(file)
    const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' }
    if (COMPRESS.has(ext) && /\bbr\b/.test(req.headers['accept-encoding'] || '')) {
      if (!cache.has(file)) cache.set(file, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }))
      body = cache.get(file)
      headers['Content-Encoding'] = 'br'
    }
    headers['Content-Length'] = body.length
    res.writeHead(200, headers).end(body)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('404')
  }
}).listen(Number(port), () => console.log(`serve-compressed : ${ROOT} sur http://localhost:${port}/`))
