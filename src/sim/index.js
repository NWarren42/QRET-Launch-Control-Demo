/**
 * Demo mode entry point.
 *
 * Set DEMO_MODE = false to restore all real server connections with no other changes.
 *
 * When DEMO_MODE is true this module:
 *   1. Patches window.fetch  → mockFetch
 *   2. Patches window.WebSocket → MockWebSocket
 *
 * All existing fetch() and new WebSocket() calls in the app automatically
 * use the mocks without any other code changes.
 */

export const DEMO_MODE = true

import { SIM_CONFIG, SENSORS } from './config.js'
import * as physics from './physics.js'
import * as stateMachine from './stateMachine.js'
import * as plumbing from './plumbing.js'
import { formatSensorLine, makeWsMsg } from './wireFormat.js'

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
          'IGN-PRIME':   { type: 'relay', defaultState: 'FALSE' },
          'IGN-FIRE':    { type: 'relay', defaultState: 'FALSE' },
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

function emitValveStatusSnapshot() {
  const { CONTROL_KEYS } = _getControlKeys()
  for (const [key, svgName] of Object.entries(CONTROL_KEYS)) {
    const open = plumbing.isOpen(key)
    const msg  = `${SIM_CONFIG.deviceName} STATUS ${svgName} ${open ? 'OPEN' : 'CLOSED'}`
    _sim.activeWs?._deliver('log', msg)
  }
}

function _getControlKeys() {
  // inline to avoid circular: config.js is already imported
  const { CONTROL_KEYS } = { CONTROL_KEYS: {
    AVRUN: 'AV-RUN', AVVENT: 'AV-VENT', AVN2OFILL: 'AV-N2O-FILL',
    AVN2FILL: 'AV-N2-FILL', AVDUMP: 'AV-DUMP', AVPURGE: 'AV-PURGE',
    IGNPRIME: 'IGN-PRIME', IGNFIRE: 'IGN-FIRE',
  }}
  return { CONTROL_KEYS }
}

// ── Command handler ───────────────────────────────────────────────────────────

async function handleCommand(body) {
  const { command, args = [] } = body
  if (command === 'STREAM' || command === 'STOP') {
    return { status: 'sent', message: `${command} acknowledged` }
  }
  if (command === 'CONTROL') {
    const [controlKey, stateStr] = args
    // Pass current fill mass for IGN-PRIME interlock check
    const readings = physics.getReadings()
    const result = stateMachine.processCommand(controlKey, stateStr, readings.LCFill)
    if (!result.ok) {
      // Return 200 (so GUI doesn't throw) but with error status
      return { status: 'error', message: result.message }
    }
    return { status: 'sent', message: result.message }
  }
  return { status: 'sent', message: 'acknowledged' }
}

// ── mockFetch ─────────────────────────────────────────────────────────────────

export async function mockFetch(input, init) {
  const url     = typeof input === 'string' ? input : input.url
  const method  = (init?.method ?? 'GET').toUpperCase()

  // Extract path from URL (strip scheme + host)
  let path = url
  try { path = new URL(url).pathname } catch { /* already a path */ }

  await _tick()  // minimal async yield so callers can await naturally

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
    // Emit valve status snapshots asynchronously so the caller's await resolves first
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

  return _jsonOk({})
}

function _jsonOk(data) {
  const body = JSON.stringify(data)
  return new Response(body, {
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

    // Register as the active WS and start the sim
    if (_sim.activeWs) {
      _sim.activeWs._stop()
    }
    _sim.activeWs = this

    // Reset sim to initial state on each new connection
    physics.resetPhysics()
    stateMachine.reset()
    plumbing.resetValves()

    // Fire ARMED_SAFE_RAIL on connect so the GUI has something to interact with
    setTimeout(() => {
      if (this !== _sim.activeWs) return
      this.readyState = 1  // OPEN
      this.onopen?.({ type: 'open' })

      // Emit a connected syslog so App.vue triggers config + status refresh
      this._deliver('syslog', `${SIM_CONFIG.deviceName} CONNECTED`)

      // Start physics loop
      physics.startLoop((readings, tElapsed) => {
        if (this !== _sim.activeWs) return
        for (const [sensorName] of Object.entries(SENSORS)) {
          const value = readings[sensorName]
          if (value === undefined) continue
          const line = formatSensorLine(SIM_CONFIG.deviceName, tElapsed, sensorName, value)
          this._deliver('log', line)
        }
      })
    }, 0)
  }

  /** Internal: push a message to the GUI's onmessage handler. */
  _deliver(channel, data) {
    if (typeof this.onmessage === 'function') {
      this.onmessage({ data: makeWsMsg(channel, data) })
    }
  }

  _stop() {
    physics.stopLoop()
  }

  // WebSocket API surface
  send(_data) {}

  close() {
    this._stop()
    if (_sim.activeWs === this) _sim.activeWs = null
    this.readyState = 3  // CLOSED
    this.onclose?.({ type: 'close', code: 1000, reason: '' })
  }

  // Properties the GUI may set
  onopen    = null
  onmessage = null
  onerror   = null
  onclose   = null
}

// ── Global patch (applied at module import time) ──────────────────────────────

if (DEMO_MODE) {
  window.fetch     = mockFetch
  window.WebSocket = MockWebSocket
}
