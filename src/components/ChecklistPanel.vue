<script setup>
import { inject, ref } from 'vue'
import { CHECKLIST_STEPS } from '../composables/useChecklist.js'

const stepIndex    = inject('checklistStepIndex',   ref(0))
const executeStep  = inject('checklistExecuteStep', () => {})
</script>

<template>
  <div class="checklist-panel">
    <div class="checklist-title">Checklist</div>
    <div class="checklist-steps">
      <div
        v-for="(step, i) in CHECKLIST_STEPS"
        :key="step.id"
        class="checklist-step"
        :class="{
          'step-done':    i < stepIndex,
          'step-current': i === stepIndex,
          'step-future':  i > stepIndex,
        }"
      >
        <span class="step-icon">
          <span v-if="i < stepIndex" class="icon-done">✓</span>
          <span v-else-if="i === stepIndex && step.type === 'auto'" class="icon-auto">◌</span>
          <span v-else-if="i === stepIndex" class="icon-active">▶</span>
          <span v-else class="icon-future">·</span>
        </span>
        <span class="step-label">{{ step.label }}</span>
        <button
          v-if="i === stepIndex && (step.type === 'action-start' || step.type === 'action-stop')"
          class="step-btn"
          :class="step.type === 'action-stop' ? 'step-btn--stop' : 'step-btn--start'"
          @click="executeStep()"
        >
          {{ step.type === 'action-start' ? 'Go' : 'End' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.checklist-panel {
  padding: 8px 4px 4px;
  border-top: 1px solid var(--border-color);
  margin-top: 6px;
}

.checklist-title {
  font-size: 0.68rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--text-secondary);
  margin-bottom: 6px;
  padding-left: 2px;
}

.checklist-steps {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.checklist-step {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 4px;
  border-radius: 4px;
  font-size: 0.76rem;
  transition: background 0.1s;
  min-width: 0;
  overflow: hidden;
}

.step-done {
  color: var(--text-secondary);
  opacity: 0.55;
}

.step-current {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
}

.step-future {
  color: var(--text-secondary);
  opacity: 0.4;
}

.step-icon {
  width: 14px;
  text-align: center;
  flex-shrink: 0;
  font-size: 0.72rem;
}

.icon-done   { color: #2ecc71; }
.icon-active { color: #3498db; font-size: 0.6rem; }
.icon-auto   { color: #f39c12; animation: pulse 1s ease-in-out infinite; }
.icon-future { color: var(--text-secondary); }

@keyframes pulse {
  0%, 100% { opacity: 0.4; }
  50%       { opacity: 1;   }
}

.step-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-btn {
  margin-left: auto;
  flex-shrink: 1;
  min-width: 0;
  padding: 2px 7px;
  border: none;
  border-radius: 4px;
  font-size: 0.7rem;
  font-weight: 700;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: filter 0.1s;
}

.step-btn:hover  { filter: brightness(1.12); }
.step-btn:active { filter: brightness(0.9);  }

.step-btn--start { background: #2ecc71; color: #fff; }
.step-btn--stop  { background: #e74c3c; color: #fff; }
</style>
