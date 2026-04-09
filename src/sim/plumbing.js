/**
 * Valve state store and orifice flow model.
 *
 * Valve keys are the alphanumeric-uppercase form that the GUI sends in
 * POST /v1/command args (e.g. 'AVRUN', 'AVN2OFILL').
 */

import { SIM_CONFIG } from './config.js'

// ── Valve state ───────────────────────────────────────────────────────────────
// Valves: true = OPEN, false = CLOSED.
// Relays: true = energised (CLOSED circuit), false = de-energised (OPEN circuit).
// Defaults are derived at startup from the control config in index.js via
// initFromConfig() — no state is hardcoded here.

const _defaults = {}
const _valves   = {}

/**
 * Initialise valve state from the server control config.
 * Called once by index.js after it defines the CONTROLS object.
 *
 * @param {Record<string, { type: 'valve'|'relay', defaultState: string }>} controls
 *   SVG-ID-keyed control definitions, e.g. { 'AV-RUN': { type: 'valve', defaultState: 'CLOSED' } }
 */
export function initFromConfig(controls) {
  for (const [svgId, ctrl] of Object.entries(controls)) {
    const key = svgId.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
    // Relay: CLOSED = energised = true; Valve: OPEN = true
    const defaultOpen = ctrl.type === 'relay'
      ? (ctrl.defaultState ?? '').toUpperCase() === 'CLOSED'
      : (ctrl.defaultState ?? '').toUpperCase() === 'OPEN'
    _defaults[key] = defaultOpen
    _valves[key]   = defaultOpen
  }
}

export function isOpen(key) {
  return _valves[key] === true
}

export function setValve(key, open) {
  if (key in _valves) _valves[key] = open
}

export function getValveStates() {
  return { ..._valves }
}

export function resetValves() {
  Object.assign(_valves, _defaults)
}

// ── Flow model ────────────────────────────────────────────────────────────────
// mdot = Cv * sqrt(max(dP, 0))

/**
 * Compute mass flow rates for all active valves.
 *
 * @param {{ run_tank_pressure_psi: number }} physicsState
 * @returns {{ fillMdot: number, ventMdot: number, runMdot: number }}
 */
export function computeFlows(physicsState) {
  const { run_tank_pressure_psi } = physicsState
  const { n2o_supply_pressure_psi, fill_Cv, vent_Cv, run_Cv } = SIM_CONFIG

  // Fill: N2O supply → run tank
  const fillDp  = Math.max(n2o_supply_pressure_psi - run_tank_pressure_psi, 0)
  const fillMdot = isOpen('AVN2OFILL') ? fill_Cv * Math.sqrt(fillDp) : 0

  // Vent: run tank → atmosphere (14.7 psi)
  const ventDp  = Math.max(run_tank_pressure_psi - 14.7, 0)
  const ventMdot = isOpen('AVVENT') ? vent_Cv * Math.sqrt(ventDp) : 0

  // Run: run tank → chamber (only meaningful during FIRING; physics.js gates this)
  const runDp   = Math.max(run_tank_pressure_psi - 14.7, 0)
  const runMdot  = isOpen('AVRUN')  ? run_Cv  * Math.sqrt(runDp)  : 0

  return { fillMdot, ventMdot, runMdot }
}
