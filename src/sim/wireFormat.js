/**
 * Pure formatting helpers — converts internal values to the wire formats
 * that the GUI's parsers expect.
 */

/**
 * Format a sensor reading into the log-stream string the GUI parses.
 * Regex in useLogStream.js: /\[[\d:]+\] \S+ ([\d.]+) ([A-Za-z]\w+):([-\d.]+)/
 *
 * @param {string} deviceName  e.g. 'PANDA-V3'
 * @param {number} timestamp   seconds (e.g. 36.799)
 * @param {string} sensorName  camelCase, e.g. 'PTRun'
 * @param {number} value
 * @returns {string}  e.g. "[21:02:21] PANDA-V3 36.799 PTRun:847.32"
 */
export function formatSensorLine(deviceName, timestamp, sensorName, value) {
  const now  = new Date()
  const hh   = String(now.getHours()).padStart(2, '0')
  const mm   = String(now.getMinutes()).padStart(2, '0')
  const ss   = String(now.getSeconds()).padStart(2, '0')
  const ts   = timestamp.toFixed(3)
  const val  = value.toFixed(4)
  return `[${hh}:${mm}:${ss}] ${deviceName} ${ts} ${sensorName}:${val}`
}

/**
 * Format a valve status update that the GUI parses via parseValveStatusMessage.
 * Pattern: /^(.+?)\s+STATUS\s+(\S+)\s+(OPEN|CLOSED)\s*$/i
 *
 * @param {string} deviceName   e.g. 'PANDA-V3'
 * @param {string} controlName  e.g. 'AV-RUN'
 * @param {string} state        'OPEN' | 'CLOSED'
 * @returns {string}
 */
export function formatStatusMessage(deviceName, controlName, state) {
  return `${deviceName} STATUS ${controlName} ${state}`
}

/**
 * Wrap a message in the WebSocket JSON envelope.
 * @param {'log'|'syslog'} channel
 * @param {string} data
 * @returns {string}  JSON string
 */
export function makeWsMsg(channel, data) {
  return JSON.stringify({ channel, data })
}
