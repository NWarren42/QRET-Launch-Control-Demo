/**
 * System state machine: tracks sim state, enforces interlocks, manages
 * auto-transitions, and queues syslog messages for the WebSocket emitter.
 */

import { SIM_CONFIG } from './config.js'
import { setValve, isOpen, resetValves } from './plumbing.js'
import { formatStatusMessage, makeWsMsg } from './wireFormat.js'
import { CONTROL_KEYS } from './config.js'

// ── States ────────────────────────────────────────────────────────────────────

export const STATE = {
  SAFE_IDLE:       'SAFE_IDLE',
  ARMED_SAFE_RAIL: 'ARMED_SAFE_RAIL',
  FILLING:         'FILLING',
  HEATING:         'HEATING',
  IGNITOR_CHECK:   'IGNITOR_CHECK',
  IGNITOR_ARMED:   'IGNITOR_ARMED',
  FIRING:          'FIRING',
  SHUTDOWN:        'SHUTDOWN',
}

// ── Internal state ────────────────────────────────────────────────────────────

let _state = STATE.SAFE_IDLE

// Callback set by index.js to deliver syslog/log messages to the active WS
let _emitMsg = null
let _ignitorTimer = null

export function setEmitter(fn) {
  _emitMsg = fn
}

function emit(channel, data) {
  _emitMsg?.(channel, data)
}

// ── State transitions ─────────────────────────────────────────────────────────

export function getState() {
  return _state
}

function transitionTo(next) {
  if (_state === next) return
  const prev = _state
  _state = next
  emit('syslog', `State: ${prev} -> ${next}`)
}

// ── Command processing ────────────────────────────────────────────────────────

/**
 * Process a CONTROL command from the GUI.
 *
 * @param {string} controlKey   e.g. 'AVRUN', 'IGNPRIME'  (already upper, stripped)
 * @param {string} stateStr     e.g. 'OPEN', 'CLOSE', 'TRUE', 'FALSE'
 * @param {number} currentFillMass   current LC-FILL reading (for ign_prime interlock)
 * @returns {{ ok: boolean, message: string }}
 */
export function processCommand(controlKey, stateStr, currentFillMass = 0) {
  const key = String(controlKey).toUpperCase().replace(/[^A-Z0-9]/g, '')
  const str = String(stateStr).toUpperCase()

  // Valve commands: GUI sends 'OPEN' to open, 'CLOSE' to close.
  const valveOpen = (str === 'OPEN' || str === 'TRUE')

  // Relay commands: GUI sends 'CLOSE' to energise, 'OPEN' to de-energise.
  // (relay CLOSED = circuit closed = energised = active)
  const relayActive = (str === 'CLOSE' || str === 'TRUE')

  switch (key) {
    case 'AVN2OFILL':
      return _cmdFill(valveOpen)
    case 'AVVENT':
      return _cmdVent(valveOpen)
    case 'AVRUN':
      return _cmdRun(valveOpen)
    case 'AVDUMP':
    case 'AVN2FILL':
    case 'AVPURGE':
      setValve(key, valveOpen)
      _emitValveStatus(key, valveOpen)
      return { ok: true, message: `${key} ${valveOpen ? 'OPEN' : 'CLOSED'}` }
    case 'IGNPRIME':
      return _cmdIgnPrime(relayActive, currentFillMass)
    case 'IGNFIRE':
      return _cmdIgnFire(relayActive)
    default:
      return { ok: true, message: `${key} acknowledged` }
  }
}

function _cmdFill(active) {
  if (active) {
    if (_state !== STATE.ARMED_SAFE_RAIL && _state !== STATE.HEATING) {
      return { ok: false, message: `Interlock: fill valve requires ARMED_SAFE_RAIL or HEATING (current: ${_state})` }
    }
    setValve('AVN2OFILL', true)
    _emitValveStatus('AVN2OFILL', true)
    transitionTo(STATE.FILLING)
    return { ok: true, message: 'AVN2OFILL OPEN — filling' }
  } else {
    setValve('AVN2OFILL', false)
    _emitValveStatus('AVN2OFILL', false)
    if (_state === STATE.FILLING) transitionTo(STATE.ARMED_SAFE_RAIL)
    return { ok: true, message: 'AVN2OFILL CLOSED' }
  }
}

function _cmdVent(active) {
  setValve('AVVENT', active)
  _emitValveStatus('AVVENT', active)
  // VENT open while ARMED → treated as HEATING-adjacent, no mandatory transition
  return { ok: true, message: `AVVENT ${active ? 'OPEN' : 'CLOSED'}` }
}

function _cmdRun(active) {
  if (active && _state !== STATE.FIRING) {
    return { ok: false, message: `Interlock: run valve requires FIRING state (current: ${_state})` }
  }
  setValve('AVRUN', active)
  _emitValveStatus('AVRUN', active)
  return { ok: true, message: `AVRUN ${active ? 'OPEN' : 'CLOSED'}` }
}

function _cmdIgnPrime(active, fillMass) {
  if (active) {
    if (_state !== STATE.ARMED_SAFE_RAIL) {
      return { ok: false, message: `Interlock: IGN-PRIME requires ARMED_SAFE_RAIL (current: ${_state})` }
    }
    if (fillMass < SIM_CONFIG.fill_target_mass_kg) {
      return { ok: false, message: `Interlock: IGN-PRIME requires fill target (${fillMass.toFixed(2)} kg < ${SIM_CONFIG.fill_target_mass_kg} kg)` }
    }
    setValve('IGNPRIME', true)
    _emitValveStatus('IGNPRIME', true)
    transitionTo(STATE.IGNITOR_CHECK)
    _scheduleIgnitorCheck()
    return { ok: true, message: 'IGN-PRIME armed — running ignitor check' }
  } else {
    setValve('IGNPRIME', false)
    _emitValveStatus('IGNPRIME', false)
    if (_state === STATE.IGNITOR_CHECK || _state === STATE.IGNITOR_ARMED) {
      _cancelIgnitorCheck()
      transitionTo(STATE.ARMED_SAFE_RAIL)
    }
    return { ok: true, message: 'IGN-PRIME disarmed' }
  }
}

function _cmdIgnFire(active) {
  if (active) {
    if (_state !== STATE.IGNITOR_ARMED) {
      return { ok: false, message: `Interlock: IGN-FIRE requires IGNITOR_ARMED (current: ${_state})` }
    }
    setValve('IGNFIRE', true)
    setValve('AVRUN', true)
    _emitValveStatus('IGNFIRE', true)
    _emitValveStatus('AVRUN', true)
    transitionTo(STATE.FIRING)
    return { ok: true, message: 'IGN-FIRE — FIRING' }
  } else {
    setValve('IGNFIRE', false)
    _emitValveStatus('IGNFIRE', false)
    return { ok: true, message: 'IGN-FIRE deactivated' }
  }
}

// ── Auto-transitions (called by physics.js) ───────────────────────────────────

/** Called by physics.js when run_tank_mass >= fill_target during FILLING. */
export function onFillTargetReached() {
  if (_state !== STATE.FILLING) return
  setValve('AVN2OFILL', false)
  _emitValveStatus('AVN2OFILL', false)
  transitionTo(STATE.ARMED_SAFE_RAIL)
  emit('syslog', `Fill target reached (${SIM_CONFIG.fill_target_mass_kg} kg)`)
}

/** Called by physics.js when burn is complete. */
export function onBurnComplete() {
  if (_state !== STATE.FIRING) return
  setValve('AVRUN', false)
  setValve('IGNFIRE', false)
  _emitValveStatus('AVRUN', false)
  _emitValveStatus('IGNFIRE', false)
  transitionTo(STATE.SHUTDOWN)
}

/** Called by physics.js when shutdown decay is done. */
export function onShutdownComplete() {
  if (_state !== STATE.SHUTDOWN) return
  transitionTo(STATE.SAFE_IDLE)
  // Auto-rearm for demo so the system is ready for another run
  setTimeout(() => armSimulator(), 200)
}

// ── Ignitor check sequence ────────────────────────────────────────────────────

function _scheduleIgnitorCheck() {
  _cancelIgnitorCheck()
  _ignitorTimer = setTimeout(() => {
    if (_state !== STATE.IGNITOR_CHECK) return
    // Emit resistance reading on the log channel so it shows up in the debug log
    const line = `[${_hhmmss()}] ${SIM_CONFIG.deviceName} 0.000 Resistance:${SIM_CONFIG.ignitor_resistance_ohm.toFixed(2)}`
    emit('log', line)
    emit('syslog', `Ignitor check passed — resistance ${SIM_CONFIG.ignitor_resistance_ohm} Ω`)
    transitionTo(STATE.IGNITOR_ARMED)
  }, SIM_CONFIG.ignitor_check_duration_s * 1000)
}

function _cancelIgnitorCheck() {
  if (_ignitorTimer !== null) {
    clearTimeout(_ignitorTimer)
    _ignitorTimer = null
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _emitValveStatus(controlKey, open) {
  const svgName = CONTROL_KEYS[controlKey] ?? controlKey
  const stateStr = open ? 'OPEN' : 'CLOSED'
  emit('log', formatStatusMessage(SIM_CONFIG.deviceName, svgName, stateStr))
}

function _hhmmss() {
  const d  = new Date()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

/** Reset to initial state (e.g. on sim restart). */
export function reset() {
  _cancelIgnitorCheck()
  _state = STATE.SAFE_IDLE
}

/** Force transition to ARMED_SAFE_RAIL, bypassing interlocks (sim panel use). */
export function armSimulator() {
  _cancelIgnitorCheck()
  transitionTo(STATE.ARMED_SAFE_RAIL)
}

/** Force all-stop back to SAFE_IDLE, clearing valves (sim panel / abort use). */
export function abortSimulator() {
  _cancelIgnitorCheck()
  resetValves()
  _state = STATE.SAFE_IDLE
  emit('syslog', 'Simulator abort — reset to SAFE_IDLE')
}
