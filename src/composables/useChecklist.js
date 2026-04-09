/**
 * Sequential demo-mode checklist.
 *
 * Tracks which step the operator is on, computes the set of control keys that
 * are currently allowed, and auto-advances through automatic steps by polling
 * the sim state machine at 100 ms.
 *
 * Must be called inside a component's setup() so that onMounted/onUnmounted
 * bind to the right component instance.
 */

import { ref, computed, onMounted, onUnmounted } from 'vue'
import { getState, STATE } from '../sim/stateMachine.js'
import { isOpen } from '../sim/plumbing.js'

// ── Step definitions ──────────────────────────────────────────────────────────
// type:
//   'action-start' — Start Test button
//   'action-stop'  — Stop Test button
//   'manual'       — awaiting operator action (listed keys are allowed)
//   'auto'         — waiting on sim state; no operator action needed

export const CHECKLIST_STEPS = [
  {
    id: 'start',
    label: 'Start Test',
    type: 'action-start',
    allowed: new Set(),
  },
  {
    id: 'close-all',
    label: 'Close All Actuated Valves',
    type: 'manual',
    // All normally-open actuated valves must be confirmed closed before propellant handling
    allowed: new Set(['AVVENT', 'AVDUMP', 'AVPURGE']),
  },
  {
    id: 'fill',
    label: 'Open Fill Valve',
    type: 'manual',
    allowed: new Set(['AVN2OFILL']),
  },
  {
    id: 'filling',
    label: 'Filling…',
    type: 'auto',
    // Allow vent during fill (operator may open for safety bleed); also allow
    // manual close of fill valve if needed
    allowed: new Set(['AVN2OFILL', 'AVVENT']),
  },
  {
    id: 'close-vent',
    label: 'Close Vent Valve',
    type: 'manual',
    allowed: new Set(['AVVENT']),
  },
  {
    id: 'prime',
    label: 'Prime Ignitor',
    type: 'manual',
    allowed: new Set(['IGNPRIME']),
  },
  {
    id: 'ign-chk',
    label: 'Ignitor Check…',
    type: 'auto',
    allowed: new Set(),
  },
  {
    id: 'fire',
    label: 'Fire Ignitor',
    type: 'manual',
    allowed: new Set(['IGNFIRE']),
  },
  {
    id: 'run',
    label: 'Open Run Valve',
    type: 'manual',
    allowed: new Set(['AVRUN']),
  },
  {
    id: 'firing',
    label: 'Firing…',
    type: 'auto',
    allowed: new Set(),
  },
  {
    id: 'shutdown',
    label: 'Shutdown…',
    type: 'auto',
    allowed: new Set(),
  },
  {
    id: 'stop',
    label: 'Stop Test',
    type: 'action-stop',
    allowed: new Set(),
  },
]

// ── Composable ────────────────────────────────────────────────────────────────

export function useChecklist(startTestFn, stopTestFn, clearSensorDataFn) {
  const stepIndex = ref(0)

  /**
   * Set of uppercase alphanumeric control keys currently allowed by the
   * checklist (e.g. 'AVRUN', 'IGNPRIME'). Empty set = nothing allowed.
   */
  const allowedControlKeys = computed(() => {
    return CHECKLIST_STEPS[stepIndex.value]?.allowed ?? new Set()
  })

  // ── Auto-advance ────────────────────────────────────────────────────────────

  function _checkAutoAdvance() {
    const state = getState()
    const id    = CHECKLIST_STEPS[stepIndex.value]?.id

    switch (id) {
      case 'close-all':
        // Advance once all normally-open actuated valves are confirmed closed
        if (!isOpen('AVVENT') && !isOpen('AVDUMP') && !isOpen('AVPURGE')) stepIndex.value++
        break

      case 'fill':
        // User opened fill valve → state transitions to FILLING
        if (state === STATE.FILLING) stepIndex.value++
        break

      case 'filling':
        // Fill complete → AVN2OFILL auto-closes, state returns to ARMED_SAFE_RAIL
        if (state === STATE.ARMED_SAFE_RAIL) stepIndex.value++
        break

      case 'close-vent':
        // Advance once AVVENT is confirmed closed
        if (!isOpen('AVVENT')) stepIndex.value++
        break

      case 'prime':
        // IGNPRIME energised → ignitor check sequence starts
        if (state === STATE.IGNITOR_CHECK || state === STATE.IGNITOR_ARMED) stepIndex.value++
        break

      case 'ign-chk':
        // Ignitor check passed → IGNITOR_ARMED
        if (state === STATE.IGNITOR_ARMED) stepIndex.value++
        break

      case 'fire':
        // IGNFIRE closed → state transitions to FIRING
        if (state === STATE.FIRING) stepIndex.value++
        break

      case 'run':
        // AV-RUN opened while in FIRING → thrust begins
        if (state === STATE.FIRING && isOpen('AVRUN')) stepIndex.value++
        break

      case 'firing':
        // Burn complete → SHUTDOWN decay begins
        if (state === STATE.SHUTDOWN) stepIndex.value++
        break

      case 'shutdown':
        // Decay complete → system auto-rearms to ARMED_SAFE_RAIL
        if (state === STATE.ARMED_SAFE_RAIL || state === STATE.SAFE_IDLE) stepIndex.value++
        break
    }
  }

  let _timer = null

  onMounted(() => {
    _timer = setInterval(_checkAutoAdvance, 100)
  })

  onUnmounted(() => {
    clearInterval(_timer)
    _timer = null
  })

  // ── Action step execution ───────────────────────────────────────────────────

  async function executeStep() {
    const step = CHECKLIST_STEPS[stepIndex.value]
    if (!step) return

    if (step.id === 'start') {
      await startTestFn()
      stepIndex.value++
    } else if (step.id === 'stop') {
      await stopTestFn()
      clearSensorDataFn?.()
      stepIndex.value = 0
    }
  }

  return {
    stepIndex,
    allowedControlKeys,
    executeStep,
  }
}
