// scripts/perf-bench.mjs — mesure de performance « PC modeste » dans un vrai Chrome (CDP).
//
//   node scripts/perf-bench.mjs <url> [--cpu 4] [--down-mbps 9] [--rtt 60] [--runs 3] [--headless]
//
// Simule un processeur ralenti (--cpu ×N) et une connexion limitée, puis mesure :
//   start_ms     : temps jusqu'au bouton START (scène 3D chargée)
//   start_kb     : octets téléchargés avant START
//   total_kb     : octets téléchargés 6 s après la fin de l'intro (iframe OS comprise)
//   intro_fps    : images/s pendant l'intro (scène rendue en continu)
//   idle_fps     : images/s du navigateur en vue d'ensemble, souris en mouvement
//   longtasks_ms : temps total des tâches > 50 ms (blocages) du chargement à la fin
//   heap_mb      : mémoire JS utilisée à la fin
//   rest_rps     : images 3D dessinées par seconde, souris immobile, vue d'ensemble
//   screen_rps   : idem en vue écran (OS), caméra immobile
// (rest_rps / screen_rps exigent ?e2e dans l'URL.)
// Cache désactivé : chaque passage est une première visite.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const argv = process.argv.slice(2)
const URL_TO_TEST = argv.find((a) => !a.startsWith('--') && !/^\d+(\.\d+)?$/.test(a)) || 'http://localhost:4174/'
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? Number(argv[i + 1]) : d }
const CPU = opt('--cpu', 4), DOWN = opt('--down-mbps', 9), RTT = opt('--rtt', 60), RUNS = opt('--runs', 3)
const HEADLESS = argv.includes('--headless')
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const PORT = 9334, W = 1400, H = 900
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function once() {
  const profile = mkdtempSync(join(tmpdir(), 'perf-bench-'))
  const args = [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, `--window-size=${W},${H}`,
    '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', 'about:blank']
  if (HEADLESS) args.unshift('--headless=new', '--enable-unsafe-swiftshader')
  const chrome = spawn(CHROME, args, { stdio: 'ignore' })
  let ws, id = 0, bytes = 0
  const pending = new Map()
  try {
    for (let i = 0; i < 60 && !ws; i++) {
      try {
        const page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page')
        if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej }) }
      } catch { ws = undefined }
      if (!ws) await sleep(200)
    }
    if (!ws) throw new Error('CDP indisponible')
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
      else if (m.method === 'Network.loadingFinished') bytes += m.params.encodedDataLength
    }
    const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })) })
    const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
    const waitFor = async (expr, label, timeout = 180000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeout) { if (await evaluate(expr)) return; await sleep(100) }
      throw new Error('timeout : ' + label)
    }
    const mouse = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
    const fps = (ms) => evaluate(`new Promise(r => { let n = 0; const t0 = performance.now();
      const f = () => { n++; performance.now() - t0 < ${ms} ? requestAnimationFrame(f) : r(n / ((performance.now() - t0) / 1000)) };
      requestAnimationFrame(f) })`)

    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable')
    await send('Network.setCacheDisabled', { cacheDisabled: true })
    await send('Network.emulateNetworkConditions', { offline: false, latency: RTT,
      downloadThroughput: DOWN * 1e6 / 8, uploadThroughput: 2e6 / 8 })
    await send('Emulation.setCPUThrottlingRate', { rate: CPU })
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
    // Observateur des tâches longues installé avant tout script de la page
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__lt = 0;
      try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt += e.duration })
        .observe({ type: 'longtask', buffered: true }) } catch {}` })

    const t0 = Date.now()
    await send('Page.navigate', { url: URL_TO_TEST })
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('START'))`, 'START')
    const start_ms = Date.now() - t0
    const start_kb = bytes / 1024
    await mouse(20, H - 20)
    await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('START')).click()`)
    await sleep(800)
    const intro_fps = await fps(3000)
    await waitFor(`document.body.innerText.includes('Survolez le moniteur')`, "fin de l'intro")
    // Vue d'ensemble : la souris balaie l'écran (suivi caméra)
    let x = 100
    const sweep = setInterval(() => { x = x > W - 100 ? 100 : x + 40; mouse(x, H - 60) }, 50)
    const idle_fps = await fps(3000)
    clearInterval(sweep)
    const rendersPerSec = async () => { const f = () => evaluate('window.__three ? window.__three.gl.info.render.frame : null')
      const a = await f(); await sleep(3000); const b = await f(); return a == null ? -1 : (b - a) / 3 }
    await sleep(7000)                       // la caméra rejoint la souris puis s'arrête
    const rest_rps = await rendersPerSec()
    for (const [x, y] of [[W / 2, H / 2 - 60], [W / 2, H / 2 - 40], [W / 2 + 5, H / 2 - 50]]) { await mouse(x, y); await sleep(150) }
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('Retour'))`, 'zoom écran', 30000)
    await sleep(3000)
    const screen_rps = await rendersPerSec()
    const total_kb = bytes / 1024
    const longtasks_ms = await evaluate('window.__lt')
    const heap_mb = (await evaluate('performance.memory ? performance.memory.usedJSHeapSize : 0')) / 1048576
    return { start_ms, start_kb, total_kb, intro_fps, idle_fps, rest_rps, screen_rps, longtasks_ms, heap_mb }
  } finally {
    try { ws?.close() } catch { /* */ }
    chrome.kill()
    await sleep(1500)
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* */ }
  }
}

const results = []
for (let i = 0; i < RUNS; i++) results.push(await once())
const med = (k) => { const v = results.map((r) => r[k]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)] }
const out = Object.fromEntries(Object.keys(results[0]).map((k) => [k, Math.round(med(k) * 10) / 10]))
console.log(`BENCH cpu×${CPU} ${DOWN} Mb/s rtt ${RTT} ms, médiane de ${RUNS} : ${JSON.stringify(out)}`)
