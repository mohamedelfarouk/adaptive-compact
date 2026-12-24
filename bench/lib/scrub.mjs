// What is taken out of a raw event line before it is kept in the repository: the figures that belong to the
// account the test ran on. A usage-limit line keeps only its verdict (allowed or not) and which limit it was;
// how full the account's windows were, when they turn and the scope ids go. A result line loses the time at
// which the login runs out. Every other line is returned untouched, byte for byte.

const mentions = line => line.includes('"rate_limit_event"') || line.includes('"credential_expires_at"')

export const withoutAccount = line => {
  if (!mentions(line)) return line
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return line
  }
  if (event === null || typeof event !== 'object') return line
  if (event.type === 'rate_limit_event' && event.rate_limit_info !== null && typeof event.rate_limit_info === 'object') {
    const { status, rateLimitType } = event.rate_limit_info
    event.rate_limit_info = { status, rateLimitType }
    return JSON.stringify(event)
  }
  if (event.type === 'result' && 'credential_expires_at' in event) {
    delete event.credential_expires_at
    return JSON.stringify(event)
  }
  return line
}

// A whole file of event lines.
export const withoutAccountLines = text => text.split('\n').map(withoutAccount).join('\n')

// The add-on's own usage reading says in words how full the account's windows are ("five_hour: 55 percent used,
// resets in 1 h 45 min"), and an agent that is asked to repeat the reading writes those words again. So these two
// figures go wherever they stand in a file, in an event, in a tool's answer or in an agent's reply. The words
// around them stay: a reader still sees that the line was said.
export const withoutUsageFigures = text =>
  text
    .replace(/\b\d+(?:\.\d+)? percent used/g, '(taken out) percent used')
    .replace(/\bresets in \d+ (?:h(?: \d+ min)?|min(?:utes?)?|d(?: \d+ h)?)/g, 'resets in (taken out)')
