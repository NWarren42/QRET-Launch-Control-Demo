<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { SIM_CONFIG } from '../sim/config.js'
import { getReadings } from '../sim/physics.js'
import { getState, armSimulator, abortSimulator, STATE } from '../sim/stateMachine.js'
import { resetSimulator } from '../sim/index.js'

// ── Live state polling (10 Hz) ───────────────────────────────────────────────

const liveState    = ref(getState())
const liveReadings = ref(getReadings())
let   _pollTimer   = null

onMounted(() => {
  _pollTimer = setInterval(() => {
    liveState.value    = getState()
    liveReadings.value = getReadings()
  }, 100)
})

onUnmounted(() => { clearInterval(_pollTimer) })

// ── State badge color ────────────────────────────────────────────────────────

const STATE_COLORS = {
  [STATE.SAFE_IDLE]:       '#666',
  [STATE.ARMED_SAFE_RAIL]: '#f39c12',
  [STATE.FILLING]:         '#3498db',
  [STATE.HEATING]:         '#e67e22',
  [STATE.IGNITOR_CHECK]:   '#9b59b6',
  [STATE.IGNITOR_ARMED]:   '#e74c3c',
  [STATE.FIRING]:          '#e74c3c',
  [STATE.SHUTDOWN]:        '#e74c3c',
}

function stateColor(s) { return STATE_COLORS[s] ?? '#666' }

// ── Sensors display ──────────────────────────────────────────────────────────

const SENSOR_LABELS = {
  PTN2Supply:           { label: 'PT N2 Supply',     unit: 'psi' },
  PTN2OSupply:          { label: 'PT N2O Supply',    unit: 'psi' },
  PTRun:                { label: 'PT Run Tank',       unit: 'psi' },
  PTPreinjector:        { label: 'PT Pre-injector',  unit: 'psi' },
  PTCombustionChamber:  { label: 'PT Chamber',       unit: 'psi' },
  TCRun:                { label: 'TC Run Tank',       unit: '°C'  },
  TCCombustionChamber:  { label: 'TC Chamber',        unit: '°C'  },
  LCFill:               { label: 'LC Fill Mass',      unit: 'kg'  },
  LCThrust:             { label: 'LC Thrust',         unit: 'N'   },
}

function fmt(v) {
  if (v === undefined || v === null) return '—'
  const a = Math.abs(v)
  if (a >= 1000) return v.toFixed(0)
  if (a >= 10)   return v.toFixed(1)
  return v.toFixed(2)
}

// ── Config editing ───────────────────────────────────────────────────────────
// SIM_CONFIG is a plain mutable object. We bind number inputs directly to it.
// Changes take effect immediately on the next physics tick.

function onCfgChange(key, evt) {
  const v = parseFloat(evt.target.value)
  if (!isNaN(v)) SIM_CONFIG[key] = v
}

const CONFIG_SECTIONS = [
  {
    title: 'Plumbing',
    fields: [
      { key: 'fill_Cv',  label: 'Fill Cv (AV-N2O-FILL)' },
      { key: 'run_Cv',   label: 'Run Cv (AV-RUN)' },
      { key: 'vent_Cv',  label: 'Vent Cv (AV-VENT)' },
    ],
  },
  {
    title: 'Initial Conditions',
    fields: [
      { key: 'n2o_supply_pressure_psi', label: 'N2O Supply Pressure (psi)' },
      { key: 'n2o_supply_mass_kg',      label: 'N2O Supply Mass (kg)' },
      { key: 'run_tank_volume_L',       label: 'Run Tank Volume (L)' },
      { key: 'fill_target_mass_kg',     label: 'Fill Target Mass (kg)' },
      { key: 'run_tank_initial_temp_C', label: 'Initial Tank Temp (°C)' },
    ],
  },
  {
    title: 'Heating',
    fields: [
      { key: 'heat_rate_psi_per_sec',  label: 'Heat Rate (psi/s)' },
      { key: 'heat_rate_degC_per_sec', label: 'Heat Rate (°C/s)' },
    ],
  },
  {
    title: 'Thrust Curve',
    fields: [
      { key: 'thrust_peak_N',    label: 'Peak Thrust (N)' },
      { key: 'burn_duration_s',  label: 'Burn Duration (s)' },
      { key: 'total_impulse_Ns', label: 'Total Impulse (N·s)' },
      { key: 'thrust_ramp_s',    label: 'Ramp Time (s)' },
      { key: 'thrust_tailoff_s', label: 'Tailoff Time (s)' },
    ],
  },
  {
    title: 'Temperatures',
    fields: [
      { key: 'tc_chamber_peak_C',    label: 'Chamber Peak Temp (°C)' },
      { key: 'tc_run_tank_ambient_C', label: 'Run Tank Ambient (°C)' },
    ],
  },
  {
    title: 'Nominal Pressures',
    fields: [
      { key: 'pt_n2_supply_nominal_psi',  label: 'N2 Supply Nominal (psi)' },
      { key: 'pt_pre_injector_drop_psi',  label: 'Pre-injector Drop (psi)' },
      { key: 'pt_chamber_nominal_psi',    label: 'Chamber Nominal (psi)' },
    ],
  },
  {
    title: 'Noise & Ignitor',
    fields: [
      { key: 'noise_fraction',           label: 'Noise Fraction' },
      { key: 'ignitor_check_duration_s', label: 'Ignitor Check Delay (s)' },
      { key: 'ignitor_resistance_ohm',   label: 'Ignitor Resistance (Ω)' },
    ],
  },
]
</script>

<template>
  <div id="sim-panel">
    <!-- ── Header ── -->
    <div class="sim-header">
      <span class="sim-title">Simulation</span>
      <span class="state-badge" :style="{ background: stateColor(liveState) }">
        {{ liveState }}
      </span>
      <div class="sim-controls">
        <button class="sim-btn sim-btn--arm"   @click="armSimulator"   :disabled="liveState === 'ARMED_SAFE_RAIL'">Arm</button>
        <button class="sim-btn sim-btn--abort" @click="abortSimulator">Abort</button>
        <button class="sim-btn sim-btn--reset" @click="resetSimulator">Reset Sim</button>
      </div>
    </div>

    <div class="sim-body">
      <!-- ── Live readings ── -->
      <div class="readings-section">
        <div class="section-title">Live Readings</div>
        <table class="readings-table">
          <tbody>
            <tr v-for="(meta, key) in SENSOR_LABELS" :key="key">
              <td class="sensor-name">{{ meta.label }}</td>
              <td class="sensor-value">{{ fmt(liveReadings[key]) }}</td>
              <td class="sensor-unit">{{ meta.unit }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- ── Config editor ── -->
      <div class="config-section">
        <div class="section-title">Simulation Parameters</div>
        <p class="config-hint">Changes take effect immediately on the next physics tick.</p>

        <div v-for="section in CONFIG_SECTIONS" :key="section.title" class="config-group">
          <div class="config-group-title">{{ section.title }}</div>
          <div class="config-fields">
            <div v-for="field in section.fields" :key="field.key" class="config-field">
              <label :for="'cfg-' + field.key" class="config-label">{{ field.label }}</label>
              <input
                :id="'cfg-' + field.key"
                type="number"
                :value="SIM_CONFIG[field.key]"
                @change="onCfgChange(field.key, $event)"
                class="config-input"
                step="any"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
#sim-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  font-size: 0.88rem;
}

/* ── Header ── */
.sim-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
  flex-wrap: wrap;
}

.sim-title {
  font-weight: 700;
  font-size: 1rem;
  color: var(--text-primary);
}

.state-badge {
  padding: 3px 10px;
  border-radius: 12px;
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: 0.05em;
  color: #fff;
}

.sim-controls {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

.sim-btn {
  padding: 5px 14px;
  border-radius: 6px;
  border: none;
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  transition: filter 0.15s;
}

.sim-btn:hover  { filter: brightness(1.1); }
.sim-btn:active { filter: brightness(0.9); }
.sim-btn:disabled { opacity: 0.4; cursor: not-allowed; filter: none; }

.sim-btn--arm   { background: #f39c12; color: #fff; }
.sim-btn--abort { background: #e74c3c; color: #fff; }
.sim-btn--reset { background: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border-color); }

/* ── Body (two-column scrollable) ── */
.sim-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  gap: 0;
}

.section-title {
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--text-secondary);
  margin-bottom: 10px;
}

/* ── Live readings ── */
.readings-section {
  width: 260px;
  flex-shrink: 0;
  padding: 14px;
  border-right: 1px solid var(--border-color);
  overflow-y: auto;
}

.readings-table {
  width: 100%;
  border-collapse: collapse;
}

.readings-table tr + tr td {
  border-top: 1px solid var(--border-color);
}

.sensor-name {
  color: var(--text-secondary);
  padding: 4px 0;
  font-size: 0.8rem;
}

.sensor-value {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--text-primary);
  padding: 4px 6px;
  white-space: nowrap;
}

.sensor-unit {
  color: var(--text-secondary);
  font-size: 0.75rem;
  white-space: nowrap;
  padding: 4px 0;
}

/* ── Config editor ── */
.config-section {
  flex: 1;
  min-width: 0;
  padding: 14px 18px;
  overflow-y: auto;
}

.config-hint {
  font-size: 0.78rem;
  color: var(--text-secondary);
  margin-bottom: 14px;
  margin-top: -4px;
}

.config-group {
  margin-bottom: 18px;
}

.config-group-title {
  font-size: 0.76rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
  margin-bottom: 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--border-color);
}

.config-fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px 16px;
}

.config-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.config-label {
  font-size: 0.76rem;
  color: var(--text-secondary);
}

.config-input {
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: 5px;
  color: var(--text-primary);
  padding: 4px 7px;
  font-size: 0.88rem;
  font-family: inherit;
  width: 100%;
  box-sizing: border-box;
}

.config-input:focus {
  outline: none;
  border-color: var(--input-focus-border);
}
</style>
