/**
 * 10 Hz physics loop — updates all state variables each tick and emits
 * sensor readings via the registered callback.
 */

import { SIM_CONFIG, SENSORS } from './config.js'
import { computeFlows, isOpen } from './plumbing.js'
import { getState, onFillTargetReached, onBurnComplete, onShutdownComplete, STATE } from './stateMachine.js'

// ── Physics state ─────────────────────────────────────────────────────────────

const _s = {
  n2o_supply_mass_kg:     SIM_CONFIG.n2o_supply_mass_kg,
  run_tank_mass_kg:       SIM_CONFIG.run_tank_initial_mass_kg,
  run_tank_pressure_psi:  n2oSatPressure(SIM_CONFIG.run_tank_initial_temp_C),
  run_tank_temp_C:        SIM_CONFIG.run_tank_initial_temp_C,
  pt_preinjector_psi:     0,
  pt_chamber_psi:         0,
  tc_chamber_C:           20,
  lc_thrust_N:            0,
  t_elapsed_s:            0,
  t_burn_start:           null,  // Date.now() when FIRING started
  t_shutdown_start:       null,
  // snapshot of values at SHUTDOWN entry for decay calculation
  _shutdown_pressure:     0,
  _shutdown_chamber_psi:  0,
  _shutdown_thrust:       0,
  _shutdown_tc_chamber:   0,
}

// ── N2O saturation pressure curve ────────────────────────────────────────────
// Rough polynomial fit for N2O vapour pressure, T in °C → psi.
// p = 0.0003·T³ − 0.02·T² + 5.5·T + 725
function n2oSatPressure(T) {
  return 0.0003 * T ** 3 - 0.02 * T ** 2 + 5.5 * T + 725
}

// Tank pressure model: empty tank is at atmospheric pressure.
// As N2O fills the tank the vapour pressure builds linearly toward the full
// saturation pressure (simple stand-in for the two-phase equilibration).
function n2oTankPressure(mass_kg, temp_C) {
  if (mass_kg <= 0) return 14.7  // empty → atmospheric
  const sat = n2oSatPressure(temp_C)
  const frac = Math.min(1, mass_kg / SIM_CONFIG.fill_target_mass_kg)
  return 14.7 + (sat - 14.7) * frac
}

// ── Gaussian noise ────────────────────────────────────────────────────────────
// Box-Muller approximation — returns a standard normal sample
function randn() {
  let u = 0, v = 0
  while (u === 0) u = Math.random()
  while (v === 0) v = Math.random()
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v)
}

// Noise = multiplicative component + small absolute component so zero-valued
// sensors (LC-Thrust, PT-Chamber etc.) still show realistic jitter.
function noisy(value) {
  const n = SIM_CONFIG.noise_fraction
  return value * (1 + n * randn()) + n * randn()
}

// ── Thrust curve ─────────────────────────────────────────────────────────────
function thrustAt(dt) {
  const { thrust_peak_N, thrust_ramp_s, burn_duration_s, thrust_tailoff_s } = SIM_CONFIG
  if (dt < 0) return 0
  if (dt <= thrust_ramp_s) return thrust_peak_N * (dt / thrust_ramp_s)
  const tailoff_start = burn_duration_s - thrust_tailoff_s
  if (dt >= burn_duration_s) return 0
  if (dt >= tailoff_start) return thrust_peak_N * (1 - (dt - tailoff_start) / thrust_tailoff_s)
  return thrust_peak_N
}

// Chamber pressure tracks thrust curve (rises to nominal at peak thrust)
function chamberPsiAt(dt) {
  const t = thrustAt(dt)
  return (t / SIM_CONFIG.thrust_peak_N) * SIM_CONFIG.pt_chamber_nominal_psi
}

// Chamber temperature tracks thrust curve
function tcChamberAt(dt) {
  const t = thrustAt(dt)
  return 20 + (t / SIM_CONFIG.thrust_peak_N) * (SIM_CONFIG.tc_chamber_peak_C - 20)
}

// ── Tick ──────────────────────────────────────────────────────────────────────

const DT = 1 / SIM_CONFIG.tick_rate_hz

function tick() {
  const state = getState()
  _s.t_elapsed_s += DT

  // Fill flow
  const { fillMdot, ventMdot, runMdot } = computeFlows(_s)
  if (state === STATE.FILLING || state === STATE.ARMED_SAFE_RAIL || state === STATE.HEATING) {
    _s.run_tank_mass_kg = Math.max(0, _s.run_tank_mass_kg + fillMdot * DT)
    _s.n2o_supply_mass_kg = Math.max(0, _s.n2o_supply_mass_kg - fillMdot * DT)
  }

  // Vent flow
  if (state !== STATE.FIRING && state !== STATE.SHUTDOWN) {
    _s.run_tank_mass_kg = Math.max(0, _s.run_tank_mass_kg - ventMdot * DT)
  }

  // Heating
  if (state === STATE.HEATING || state === STATE.ARMED_SAFE_RAIL && isOpen('AVVENT') === false && false) {
    // Heating state: temperature driven by heater (Kasa plug)
  }
  // Simpler: HEATING state is managed externally; we just allow pressure to rise with temp
  // For demo: use a simple model — if in HEATING, temp rises; else stays at ambient
  // (Actual HEATING state transition handled in stateMachine via Kasa toggle — we skip
  //  that complexity and just let the operator vent/fill in demo.)

  // Update temp: always slowly relax toward ambient unless we explicitly heat
  // (stateMachine doesn't currently auto-enter HEATING from Kasa, so this is a
  //  gentle passive model)
  if (state === STATE.HEATING) {
    _s.run_tank_temp_C = Math.min(30, _s.run_tank_temp_C + SIM_CONFIG.heat_rate_degC_per_sec * DT)
  } else if (state !== STATE.FIRING && state !== STATE.SHUTDOWN) {
    // Passive cooling back to ambient
    const diff = _s.run_tank_temp_C - SIM_CONFIG.tc_run_tank_ambient_C
    if (Math.abs(diff) > 0.01) _s.run_tank_temp_C -= diff * 0.01 * DT
  }

  // Update run tank pressure from tank pressure model
  _s.run_tank_pressure_psi = n2oTankPressure(_s.run_tank_mass_kg, _s.run_tank_temp_C)

  // Fill target auto-close
  if (state === STATE.FILLING && _s.run_tank_mass_kg >= SIM_CONFIG.fill_target_mass_kg) {
    onFillTargetReached()
  }

  // FIRING
  if (state === STATE.FIRING) {
    const runOpen = isOpen('AVRUN')

    // Burn clock only starts (and counts) while AV-RUN is open
    if (runOpen) {
      if (_s.t_burn_start === null) _s.t_burn_start = Date.now()
    }
    const dt_burn = (_s.t_burn_start !== null) ? (Date.now() - _s.t_burn_start) / 1000 : 0

    // Thrust only flows when AV-RUN is open
    _s.lc_thrust_N    = runOpen ? thrustAt(dt_burn) : 0
    _s.pt_chamber_psi = runOpen ? chamberPsiAt(dt_burn) : 0
    _s.tc_chamber_C   = runOpen ? tcChamberAt(dt_burn) : _s.tc_chamber_C

    // Oxidizer consumption — derived from thrust / specific impulse approximation
    const Isp_approx = SIM_CONFIG.total_impulse_Ns / (SIM_CONFIG.fill_target_mass_kg * 9.81)
    const mdot_burn  = _s.lc_thrust_N / (Isp_approx * 9.81)
    _s.run_tank_mass_kg = Math.max(0, _s.run_tank_mass_kg - mdot_burn * DT)

    // Run tank pressure drops as oxidizer is consumed
    _s.run_tank_pressure_psi = n2oTankPressure(_s.run_tank_mass_kg, _s.run_tank_temp_C)

    if (runOpen && dt_burn >= SIM_CONFIG.burn_duration_s) {
      onBurnComplete()
      _s.t_burn_start = null
    }
  }

  // SHUTDOWN decay
  if (state === STATE.SHUTDOWN) {
    if (_s.t_shutdown_start === null) {
      _s.t_shutdown_start = Date.now()
      _s._shutdown_pressure    = _s.run_tank_pressure_psi
      _s._shutdown_chamber_psi = _s.pt_chamber_psi
      _s._shutdown_thrust      = _s.lc_thrust_N
      _s._shutdown_tc_chamber  = _s.tc_chamber_C
    }
    const dt_sd = (Date.now() - _s.t_shutdown_start) / 1000
    const frac  = Math.max(0, 1 - dt_sd / SIM_CONFIG.shutdown_decay_s)
    _s.run_tank_pressure_psi = _s._shutdown_pressure    * frac
    _s.pt_chamber_psi        = _s._shutdown_chamber_psi * frac
    _s.lc_thrust_N           = _s._shutdown_thrust      * frac
    _s.tc_chamber_C          = 20 + (_s._shutdown_tc_chamber - 20) * frac

    if (dt_sd >= SIM_CONFIG.shutdown_decay_s) {
      _s.t_shutdown_start = null
      onShutdownComplete()
    }
  } else {
    _s.t_shutdown_start = null
  }

  // Pre-injector (only meaningful when AVRUN open or about to fire)
  _s.pt_preinjector_psi = isOpen('AVRUN') || state === STATE.FIRING
    ? Math.max(0, _s.run_tank_pressure_psi - SIM_CONFIG.pt_pre_injector_drop_psi)
    : 0

  // Reset burn timer when not firing
  if (state !== STATE.FIRING) {
    _s.t_burn_start = null
  }
}

// ── Sensor readings ───────────────────────────────────────────────────────────

export function getReadings() {
  return {
    PTN2Supply:           noisy(SIM_CONFIG.pt_n2_supply_nominal_psi),
    PTN2OSupply:          noisy(SIM_CONFIG.n2o_supply_pressure_psi),  // upstream supply bottle
    PTRun:                noisy(_s.run_tank_pressure_psi),
    PTPreinjector:        noisy(_s.pt_preinjector_psi),
    PTCombustionChamber:  noisy(_s.pt_chamber_psi),
    TCRun:                noisy(_s.run_tank_temp_C),
    TCCombustionChamber:  noisy(_s.tc_chamber_C),
    LCFill:               noisy(_s.run_tank_mass_kg),
    LCThrust:             noisy(_s.lc_thrust_N),
    Resistance:           isOpen('IGNPRIME') ? noisy(0) : noisy(SIM_CONFIG.ignitor_resistance_ohm),
  }
}

// ── Loop management ───────────────────────────────────────────────────────────

let _timer = null
let _emitFn = null

export function startLoop(emitFn) {
  stopLoop()
  _emitFn = emitFn
  _timer = setInterval(() => {
    tick()
    _emitFn?.(getReadings(), _s.t_elapsed_s)
  }, DT * 1000)
}

export function stopLoop() {
  if (_timer !== null) {
    clearInterval(_timer)
    _timer = null
  }
  _emitFn = null
}

/** Reset physics state to initial conditions. */
export function resetPhysics() {
  _s.n2o_supply_mass_kg    = SIM_CONFIG.n2o_supply_mass_kg
  _s.run_tank_mass_kg      = SIM_CONFIG.run_tank_initial_mass_kg
  _s.run_tank_temp_C       = SIM_CONFIG.run_tank_initial_temp_C
  _s.run_tank_pressure_psi = n2oTankPressure(SIM_CONFIG.run_tank_initial_mass_kg, SIM_CONFIG.run_tank_initial_temp_C)
  _s.pt_preinjector_psi    = 0
  _s.pt_chamber_psi        = 0
  _s.tc_chamber_C          = 20
  _s.lc_thrust_N           = 0
  _s.t_elapsed_s           = 0
  _s.t_burn_start          = null
  _s.t_shutdown_start      = null
}
