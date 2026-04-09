/**
 * All tunable simulation parameters.
 * Adjust these freely without touching any other sim file.
 */

export const SIM_CONFIG = {
  // ── Device identity ──────────────────────────────────────────────────────────
  deviceName: 'PANDA-V3',

  // ── Plumbing — valve flow coefficients ──────────────────────────────────────
  // mdot = Cv * sqrt(dP_psi) kg/s — tune these to control fill/vent speed
  fill_Cv:  0.03,   // AV-N2O-FILL — fills ~12 kg in ~15–20 s
  run_Cv:   0.05,   // AV-RUN (firing oxidizer flow)
  vent_Cv:  0.003,  // AV-VENT — slow enough that fill equilibrium mass exceeds fill_target

  // ── Initial conditions ───────────────────────────────────────────────────────
  n2o_supply_pressure_psi: 850,  // upstream supply, treated as fixed reservoir
  n2o_supply_mass_kg:       20,  // large reservoir
  run_tank_volume_L:        20,
  fill_target_mass_kg:      12,
  run_tank_initial_mass_kg:  0,
  run_tank_initial_temp_C:  20,

  // ── Heating ──────────────────────────────────────────────────────────────────
  heat_rate_psi_per_sec:   5,
  heat_rate_degC_per_sec:  0.5,

  // ── Thrust curve ─────────────────────────────────────────────────────────────
  thrust_peak_N:      5000,
  burn_duration_s:       7,
  total_impulse_Ns:  30000,
  thrust_ramp_s:       0.3,   // linear ramp to peak
  thrust_tailoff_s:    1.0,   // linear decay from peak

  // ── Temperatures ─────────────────────────────────────────────────────────────
  tc_chamber_peak_C:  1800,
  tc_run_tank_ambient_C: 20,

  // ── Sensor noise ─────────────────────────────────────────────────────────────
  noise_fraction: 0.005,  // fractional Gaussian noise on every reading

  // ── Nominal operating pressures ──────────────────────────────────────────────
  pt_n2_supply_nominal_psi:   200,  // N2 pressurant line (static display)
  pt_pre_injector_drop_psi:   100,  // pt_preinjector = run_tank − this value
  pt_chamber_nominal_psi:     500,  // reached during steady-state firing

  // ── Shutdown decay ───────────────────────────────────────────────────────────
  shutdown_decay_s: 5,  // time for pressures/thrust to decay after SHUTDOWN

  // ── Physics loop ─────────────────────────────────────────────────────────────
  tick_rate_hz: 10,

  // ── Ignitor check ────────────────────────────────────────────────────────────
  ignitor_check_duration_s: 2,
  ignitor_resistance_ohm:   7.2,
}

// ── Sensor names (camelCase, normalise to match SVG IDs) ─────────────────────
// SVG ID       normalizeId()     Sensor name    normalizeId()
// PT-N2-SUPPLY → ptn2supply   ≡  PTN2Supply   → ptn2supply
export const SENSORS = {
  PTN2Supply:            { svgId: 'PT-N2-SUPPLY' },
  PTN2OSupply:           { svgId: 'PT-N2O-SUPPLY' },
  PTRun:                 { svgId: 'PT-RUN' },
  PTPreinjector:         { svgId: 'PT-PREINJECTOR' },
  PTCombustionChamber:   { svgId: 'PT-COMBUSTION-CHAMBER' },
  TCRun:                 { svgId: 'TC-RUN' },
  TCCombustionChamber:   { svgId: 'TC-COMBUSTION-CHAMBER' },
  LCFill:                { svgId: 'LC-FILL' },
  LCThrust:              { svgId: 'LC-THRUST' },
  Resistance:            { svgId: null },
}

// ── Control keys (alphanumeric uppercase — format sent in POST /v1/command) ──
// SVG ID        toControlKey()    Key
// AV-N2O-FILL → AVN2OFILL
export const CONTROL_KEYS = {
  AVRUN:     'AV-RUN',
  AVVENT:    'AV-VENT',
  AVN2OFILL: 'AV-N2O-FILL',
  AVN2FILL:  'AV-N2-FILL',
  AVDUMP:    'AV-DUMP',
  AVPURGE:   'AV-PURGE',
  IGNPRIME:  'IGN-PRIME',
  IGNFIRE:   'IGN-FIRE',
}
