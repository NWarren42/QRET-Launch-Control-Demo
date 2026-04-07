/**
 * Demo mode entry point.
 *
 * DEMO_MODE is persisted in localStorage ('qret-demo-mode').
 * Default is true (demo on). The settings modal exposes a toggle that
 * saves the preference and reloads the page.
 *
 * When DEMO_MODE is true this module patches window.fetch and window.WebSocket
 * so all existing network calls in the app automatically use the sim without
 * any other code changes.
 */

export const DEMO_MODE = localStorage.getItem('qret-demo-mode') !== 'false'

import { SIM_CONFIG, SENSORS } from './config.js'
import * as physics from './physics.js'
import * as stateMachine from './stateMachine.js'
import * as plumbing from './plumbing.js'
import { formatSensorLine, makeWsMsg } from './wireFormat.js'

// ── Save originals before any patching ───────────────────────────────────────
const _origFetch     = window.fetch.bind(window)
const _origWebSocket = window.WebSocket

// ── Singleton: one active WebSocket at a time ─────────────────────────────────

const _sim = {
  activeWs: /** @type {MockWebSocket|null} */ null,
}

// Wire up the state machine emitter so syslog/log messages reach the active WS
stateMachine.setEmitter((channel, data) => {
  _sim.activeWs?._deliver(channel, data)
})

// ── Config response (matches real schema the GUI reads) ───────────────────────

function buildConfigResponse() {
  return {
    count: 1,
    configs: {
      [SIM_CONFIG.deviceName]: {
        deviceName: SIM_CONFIG.deviceName,
        deviceType: 'Hot Fire',
        controls: {
          'AV-RUN':      { type: 'valve', defaultState: 'CLOSED' },
          'AV-VENT':     { type: 'valve', defaultState: 'CLOSED' },
          'AV-N2O-FILL': { type: 'valve', defaultState: 'CLOSED' },
          'AV-N2-FILL':  { type: 'valve', defaultState: 'CLOSED' },
          'AV-DUMP':     { type: 'valve', defaultState: 'CLOSED' },
          'AV-PURGE':    { type: 'valve', defaultState: 'CLOSED' },
          'IGN-PRIME':   { type: 'relay', defaultState: 'OPEN' },
          'IGN-FIRE':    { type: 'relay', defaultState: 'OPEN' },
        },
        sensorInfo: {
          pressureTransducers: {
            'PT-N2-SUPPLY': null,
            'PT-N2O-SUPPLY': null,
            'PT-RUN': null,
            'PT-PREINJECTOR': null,
            'PT-COMBUSTION-CHAMBER': null,
          },
          thermocouples: {
            'TC-RUN': null,
            'TC-COMBUSTION-CHAMBER': null,
          },
          loadCells: {
            'LC-FILL': null,
            'LC-THRUST': null,
          },
        },
      },
    },
  }
}

// ── Valve status snapshot (for /status endpoint) ──────────────────────────────

const _CONTROL_KEYS = {
  AVRUN: 'AV-RUN', AVVENT: 'AV-VENT', AVN2OFILL: 'AV-N2O-FILL',
  AVN2FILL: 'AV-N2-FILL', AVDUMP: 'AV-DUMP', AVPURGE: 'AV-PURGE',
  IGNPRIME: 'IGN-PRIME', IGNFIRE: 'IGN-FIRE',
}

function emitValveStatusSnapshot() {
  for (const [key, svgName] of Object.entries(_CONTROL_KEYS)) {
    const open = plumbing.isOpen(key)
    const msg  = `${SIM_CONFIG.deviceName} STATUS ${svgName} ${open ? 'OPEN' : 'CLOSED'}`
    _sim.activeWs?._deliver('log', msg)
  }
}

// ── Command handler ───────────────────────────────────────────────────────────

async function handleCommand(body) {
  const { command, args = [] } = body
  if (command === 'STREAM' || command === 'STOP') {
    return { status: 'sent', message: `${command} acknowledged` }
  }
  if (command === 'CONTROL') {
    const [controlKey, stateStr] = args
    const readings = physics.getReadings()
    const result = stateMachine.processCommand(controlKey, stateStr, readings.LCFill)
    if (!result.ok) {
      return { status: 'error', message: result.message }
    }
    return { status: 'sent', message: result.message }
  }
  return { status: 'sent', message: 'acknowledged' }
}

// ── mockFetch ─────────────────────────────────────────────────────────────────
// Only intercepts known API paths. Everything else (SVG files, fonts, etc.)
// is passed through to the real fetch so static assets load normally.

const _API_PATHS = ['/health', '/auth', '/config', '/status', '/v1/']

function _isApiPath(path) {
  return _API_PATHS.some(p => path === p || path.endsWith(p) || path.includes(p))
}

export async function mockFetch(input, init) {
  const url    = typeof input === 'string' ? input : input.url
  const method = (init?.method ?? 'GET').toUpperCase()

  let path = url
  try { path = new URL(url).pathname } catch { /* relative URL, use as-is */ }

  // Pass non-API requests (SVG, fonts, static assets) to the real fetch
  if (!_isApiPath(path)) {
    return _origFetch(input, init)
  }

  await _tick()

  if (path === '/health' || path.endsWith('/health')) {
    return _jsonOk({ message: 'The server is alive!' })
  }
  if (path === '/auth' || path.endsWith('/auth')) {
    return _jsonOk({ message: 'Authenticated as, admin!' })
  }
  if (path === '/config' || path.endsWith('/config')) {
    return _jsonOk(buildConfigResponse())
  }
  if (path === '/status' || path.endsWith('/status')) {
    setTimeout(emitValveStatusSnapshot, 50)
    return _jsonOk({ message: 'ok' })
  }
  if (path.includes('/v1/command')) {
    let body = {}
    if (init?.body) {
      try { body = JSON.parse(init.body) } catch {}
    }
    const result = await handleCommand(body)
    return _jsonOk(result)
  }
  if (path.includes('/v1/kasa/discover')) {
    return _jsonOk([])
  }
  if (path.includes('/v1/kasa')) {
    if (method === 'POST') return _jsonOk({})
    return _jsonOk([])
  }

  return _origFetch(input, init)
}

function _jsonOk(data) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function _tick() {
  return new Promise(r => setTimeout(r, 0))
}

// ── MockWebSocket ─────────────────────────────────────────────────────────────

export class MockWebSocket {
  constructor(url) {
    this.url        = url
    this.readyState = 0  // CONNECTING

    if (_sim.activeWs) _sim.activeWs._stop()
    _sim.activeWs = this

    physics.resetPhysics()
    stateMachine.reset()
    plumbing.resetValves()

    setTimeout(() => {
      if (this !== _sim.activeWs) return
      this.readyState = 1  // OPEN
      this.onopen?.({ type: 'open' })

      // Trigger App.vue's config + status refresh
      this._deliver('syslog', `${SIM_CONFIG.deviceName} CONNECTED`)
      // Auto-arm so the fill valve interlock is satisfied from the start
      stateMachine.armSimulator()

      physics.startLoop((readings, tElapsed) => {
        if (this !== _sim.activeWs) return
        for (const sensorName of Object.keys(SENSORS)) {
          const value = readings[sensorName]
          if (value === undefined) continue
          const line = formatSensorLine(SIM_CONFIG.deviceName, tElapsed, sensorName, value)
          this._deliver('log', line)
        }
      })
    }, 0)
  }

  _deliver(channel, data) {
    if (typeof this.onmessage === 'function') {
      this.onmessage({ data: makeWsMsg(channel, data) })
    }
  }

  _stop() {
    physics.stopLoop()
  }

  send(_data) {}

  close() {
    this._stop()
    if (_sim.activeWs === this) _sim.activeWs = null
    this.readyState = 3  // CLOSED
    this.onclose?.({ type: 'close', code: 1000, reason: '' })
  }

  onopen    = null
  onmessage = null
  onerror   = null
  onclose   = null
}

// ── Full sim reset (called from sim_panel) ────────────────────────────────────

export function resetSimulator() {
  stateMachine.abortSimulator()
  physics.resetPhysics()
  plumbing.resetValves()
  stateMachine.armSimulator()
  setTimeout(emitValveStatusSnapshot, 50)
}

// ── Global patch ──────────────────────────────────────────────────────────────

if (DEMO_MODE) {
  window.fetch     = mockFetch
  window.WebSocket = MockWebSocket
}
