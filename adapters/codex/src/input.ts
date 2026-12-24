import { texts } from '../../../plugins/adacompact/core/texts'
import type { Settings } from '../../../plugins/adacompact/core/types'

/*
 * What comes in on both roads to Codex: the fields of the tool's call, and a setting typed on a command line.
 * It sits in a file of its own so that the plugin's tool server carries none of the driver's code.
 */

/** The fields the agent may send. There is no "keep" field: the compaction takes no text. */
export const inputSchema = (settings: Settings) => ({
  type: 'object' as const,
  properties: settings.requests
    ? {
        action: { type: 'string', enum: ['usage', 'request', 'cancel'] },
        note: { type: 'string', description: texts.noteField(settings.noteMaxChars) },
        ...(settings.allowForce ? { force: { type: 'boolean', description: texts.forceField } } : {}),
      }
    : { action: { type: 'string', enum: ['usage'] } },
  required: ['action'],
})

/** "true" and "false" are switches, whole numbers are numbers, the rest stays text for settingsFrom to name. */
export const valueOf = (raw: string): unknown =>
  raw === 'true' ? true : raw === 'false' ? false : /^-?\d+$/.test(raw) ? Number(raw) : raw
