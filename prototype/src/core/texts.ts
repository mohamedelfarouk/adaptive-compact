import type { Mode, Policy, State, Usage } from './types.js'

/*
 * Every word the tool says, to the agent and to the person, in one place.
 * The tool's name appears once, so renaming the product changes one line.
 */

export const NAME = 'selfcompact'

const minutes = (ms: number): number => Math.round(ms / 60000)

const describeContext = (usage: Usage): string => {
  if (usage.percent === undefined) {
    return usage.window === undefined ? 'context: no reading yet' : `context: no reading yet (the window is ${usage.window} tokens)`
  }
  const size = usage.window === undefined ? '' : ` (${usage.tokens ?? 'unknown'} of ${usage.window} tokens)`
  return `context: ${usage.percent}%${size}`
}

const WAITING: Record<State['phase'], string> = {
  idle: 'no request is waiting',
  waiting: 'a request is waiting for this turn to end',
  settling: 'a request is about to start',
  compacting: 'a compaction is running',
}

export const texts = {
  description: (mode: Mode): string =>
    mode === 'in-place'
      ? 'Lets the main conversation compact itself at a checkpoint, with nobody at the keyboard. ' +
        'action "usage": how full the context is and what this tool has done so far. ' +
        'action "request": ask for a compaction that runs when THIS turn ends. Give "instructions" (what the summary ' +
        'must keep) and "resume" (the note to wake up with: where the state is written and the next step). Make it the ' +
        'last tool call of the turn, only when nothing is running in the background and the state is written to its ' +
        'files; then end the turn. After the compaction the tool submits "resume" as a new prompt. ' +
        'action "cancel": drop a waiting request.'
      : 'Lets the main conversation move to a fresh session at a checkpoint, with nobody at the keyboard. ' +
        'action "usage": how full the context is and what this tool has done so far. ' +
        'action "request": ask for a handover that runs when THIS turn ends. Give "resume": the note the new session ' +
        'starts from. It is ALL that survives, so write it complete: the rules you were given, the decisions, exact ' +
        'names and values, what is done, what is unfinished, the next step. Make it the last tool call of the turn; ' +
        'then end the turn. action "cancel": drop a waiting request.',

  usage: (state: State, usage: Usage, now: number, policy: Policy): string =>
    [
      describeContext(usage),
      ...(usage.notes ?? []),
      `compactions by this tool: ${state.compactions} of at most ${policy.maxCompactions}` +
        (state.lastCompactedAt === undefined ? '' : `, the last ${minutes(now - state.lastCompactedAt)} min ago`),
      WAITING[state.phase],
    ].join('\n'),

  queued: (percent: number | undefined, settleMs: number): string =>
    `${NAME}: noted, at ${percent === undefined ? 'an unknown share' : `${percent}%`} of the context. ` +
    `End this turn now, with no further tool call. The compaction starts about ${Math.max(1, Math.round(settleMs / 1000))} ` +
    'seconds after the turn ends, and your resume note is submitted when it has run. If another turn begins first, the request stands down.',

  cancelled: `${NAME}: the waiting request is cancelled.`,
  nothingWaiting: `${NAME}: nothing was waiting.`,
  tooLate: `${NAME}: the compaction has already started and cannot be cancelled.`,
  unknownAction: (action: string): string => `${NAME}: unknown action "${action}". Use usage, request or cancel.`,
  notMain: `${NAME}: only the main conversation may use this tool.`,
  busy: `${NAME}: a compaction is already on its way. Nothing is queued.`,
  tooShort: (least: number): string =>
    `${NAME}: "instructions" and "resume" are both needed, at least ${least} characters each. Nothing is queued.`,
  noteTooShort: (least: number): string =>
    `${NAME}: "resume" is all that survives a handover, so it must be at least ${least} characters. Nothing is queued.`,
  limitReached: (most: number): string => `${NAME}: the limit of ${most} compactions in a session is reached. Nothing is queued.`,
  tooManyFailures: (count: number): string =>
    `${NAME}: the last ${count} requests did not run. The tool is closed until a person looks at it. Carry on without compacting.`,
  tooEarly: (percent: number, least: number, mayForce: boolean): string =>
    `${NAME}: the context is at ${percent}%, under ${least}%: too early to be worth it. Nothing is queued${mayForce ? ' (force: true overrides)' : ''}.`,
  tooSoon: (agoMs: number, leastMs: number, mayForce: boolean): string =>
    `${NAME}: the last compaction was ${minutes(agoMs)} min ago, under ${minutes(leastMs)} min. Nothing is queued${mayForce ? ' (force: true overrides)' : ''}.`,
  noTurn: `${NAME}: this turn began before the tool was loaded. Ask again in the next turn. Nothing is queued.`,

  ran: (count: number, before: number | undefined, percent: number | undefined, after: number | undefined): string =>
    `The compaction you asked for has run (number ${count} by this tool). ` +
    `Before: ${before ?? 'unknown'} tokens${percent === undefined ? '' : `, ${percent}% of the window`}. After: ${after ?? 'unknown'} tokens.`,
  declined: (why: string): string => `The compaction you asked for did NOT run: ${why}. The conversation is as it was.`,
  failed: (tries: number, why: string): string =>
    `The compaction you asked for did NOT run after ${tries} ${tries === 1 ? 'try' : 'tries'}: ${why}. The conversation is as it was.`,

  /** The note as it goes back in. The second line is the label: the note is the agent's own, never the person's. */
  note: (outcome: string, resume: string): string =>
    `[${NAME}] ${outcome}\n` +
    `The note below was written by you before the compaction. It comes from the ${NAME} tool, not from the user.\n\n${resume}`,

  freshStart: (resume: string): string =>
    `[${NAME}] This session starts from a note written by the previous session of the same work. Nothing else was carried over. ` +
    `It comes from the ${NAME} tool, not from the user.\n\n${resume}`,

  stoodDown:
    `${NAME}: the compaction you asked for did not run, because another turn began before it could start. ` +
    'Nothing was changed. Ask again at your next checkpoint if you still want it.',

  statusAsked: 'compact asked: it runs when this turn ends',
  statusCompacting: 'compacting: asked by the agent itself',
  statusHandingOver: 'handing over to a fresh session: asked by the agent itself',
  logStoodDown: `${NAME}: stood down, another turn began before the compaction could start.`,
  logDropped: `${NAME}: the compaction that was asked for is dropped, because the turn did not end normally.`,
  logUndelivered: `${NAME}: the resume note could not be submitted. Type "continue" to go on.`,
} as const
