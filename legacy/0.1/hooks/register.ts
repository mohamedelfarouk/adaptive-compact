import type { EngineInterface, Register, SessionUsage } from 'claude-code'

/*
 * selfcompact: the main conversation may ask for a compaction of itself.
 *
 * The mod never decides to compact. It acts on one request at a time, made by the model with
 * the tool below during the turn that has just ended. It then compacts the conversation with
 * the model's own instructions (the same call /compact makes) and submits the model's own
 * resume note as a new prompt, so the work goes on with nobody at the keyboard.
 *
 * Limits: at most MAX_COMPACTIONS in a session, MIN_GAP_MS apart, none under MIN_PERCENT of
 * the context unless forced. A request is dropped when its turn was interrupted or ended on an
 * error, and it stands down when another turn begins before the compaction could start.
 */

const TOOL = 'mcp__selfcompact__selfcompact'
const FIRST_WAIT_MS = 1500
const RETRY_MS = 3000
const MAX_TRIES = 40
const MIN_GAP_MS = 20 * 60 * 1000
const MAX_COMPACTIONS = 8
const MIN_PERCENT = 20
const MIN_TEXT = 40

type Asked = {
  instructions: string
  resume: string
  turnId: string
  percent: number | undefined
}

let asked: Asked | null = null
let mainTurnId: string | undefined
let isMainTurnRunning = false
let isCompacting = false
let lastCompactAt = 0
let compactions = 0
const journal: string[] = []

const FROM_THE_MOD =
  'This line comes from the selfcompact mod. It repeats the resume note that Claude itself wrote before the compact. It is not a message from Mohamed.'

const STOOD_DOWN =
  'selfcompact: the compact you asked for did not run, because another turn began before it could start. Nothing was changed. Ask again at your next checkpoint if you still want it.'

const stamp = (ms: number): string => {
  try {
    return new Date(ms).toISOString()
  } catch {
    return String(ms)
  }
}

const short = (error: unknown): string => String(error).slice(0, 300)

const record = async ($: EngineInterface, line: string): Promise<void> => {
  try {
    const now = await $.clock.now()
    journal.push(`${stamp(now)} ${line}`)
    const { scratchpadDir } = await $.session.info()
    if (scratchpadDir !== undefined) {
      await $.fs.write(`${scratchpadDir}/selfcompact-journal.txt`, `${journal.join('\n')}\n`)
    }
  } catch {
    // The journal is a convenience: a failed write never stops a compaction.
  }
}

const describe = (usage: SessionUsage, now: number): string => {
  const { context, rateLimits } = usage
  const lines = [
    context.percent === undefined
      ? `context: no reading yet (the window is ${context.window} tokens)`
      : `context: ${context.percent}% (${context.tokens ?? 'unknown'} of ${context.window} tokens)`,
  ]
  for (const limit of rateLimits) {
    lines.push(
      `${limit.kind}: ${limit.percentUsed}% used${limit.resetsAt === undefined ? '' : `, resets ${limit.resetsAt}`}`,
    )
  }
  lines.push(
    `compactions by this mod: ${compactions} of at most ${MAX_COMPACTIONS}${
      lastCompactAt === 0 ? '' : `, the last ${Math.round((now - lastCompactAt) / 60000)} min ago`
    }`,
  )
  lines.push(asked === null ? 'no request is waiting' : 'a request is waiting for this turn to end')
  return lines.join('\n')
}

const attempt = async ($: EngineInterface, tries: number): Promise<void> => {
  const request = asked
  if (request === null || isCompacting) return

  if (isMainTurnRunning) {
    asked = null
    $.ui.status(undefined)
    $.ui.log('selfcompact: stood down, another turn began before the compact could start.')
    await record($, 'stood down: another turn began first')
    try {
      await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: STOOD_DOWN }] } })
    } catch {
      // A courtesy note: the request is already dropped.
    }
    return
  }

  isCompacting = true
  let outcome: string
  try {
    const before = await $.session.usage()
    $.ui.status('compacting: asked by Claude itself')
    const out = await $.session.compact({ instructions: request.instructions })
    if (out.skip !== undefined) {
      outcome = `The compact you asked for did NOT run: ${out.skip}. The conversation is as it was.`
      await record($, `skipped: ${out.skip}`)
    } else {
      compactions += 1
      lastCompactAt = await $.clock.now()
      const was = out.tokensBefore ?? before.context.tokens
      const share = before.context.percent === undefined ? '' : `, ${before.context.percent}% of the window`
      outcome =
        `The compact you asked for has run (number ${compactions} by this mod). ` +
        `Before: ${was ?? 'unknown'} tokens${share}. After: ${out.tokensAfter ?? 'unknown'} tokens.`
      await record($, `compacted: ${was ?? '?'} -> ${out.tokensAfter ?? '?'} tokens`)
    }
  } catch (error) {
    isCompacting = false
    if (tries < MAX_TRIES) {
      $.clock.after(RETRY_MS, () => {
        void attempt($, tries + 1)
      })
      return
    }
    outcome = `The compact you asked for did NOT run after ${tries} tries: ${short(error)}. The conversation is as it was.`
    await record($, `failed after ${tries} tries: ${short(error)}`)
  }

  asked = null
  isCompacting = false
  $.ui.status(undefined)
  try {
    await $.prompt.submit({ text: `[selfcompact] ${outcome}\n${FROM_THE_MOD}\n\n${request.resume}` })
    await record($, 'the resume note was submitted')
  } catch (error) {
    await record($, `the resume note could NOT be submitted: ${short(error)}`)
    $.ui.log('selfcompact: the resume note could not be submitted. Type "continue" to go on.')
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'selfcompact',
      description:
        'Lets the main conversation compact itself at a checkpoint, with nobody at the keyboard. ' +
        'action "usage": how full the context is, the rate limits, and what this mod has done so far. ' +
        'action "request": ask for a compaction that runs when THIS turn ends. Give "instructions" (what the ' +
        'summary must keep) and "resume" (the note to wake up with: where the state is written and the next ' +
        'step). Make it the last tool call of the turn, only when nothing is running in the background and the ' +
        'state is written to its files; then end the turn. After the compaction the mod submits "resume" as a ' +
        'new prompt. action "cancel": drop a waiting request.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['usage', 'request', 'cancel'] },
          instructions: {
            type: 'string',
            description: 'For "request": what the summary must keep or stress, as typed after /compact.',
          },
          resume: {
            type: 'string',
            description: 'For "request": the note submitted as the next prompt once the compaction has run.',
          },
          force: {
            type: 'boolean',
            description:
              'For "request": true skips the two soft limits (context under 20 percent; under 20 minutes since the last one).',
          },
        },
        required: ['action'],
      },
    })
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      mainTurnId = e.turnId
      isMainTurnRunning = true
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined) return done
    isMainTurnRunning = false
    if (asked === null) return done
    if (e.reason !== 'answer' || asked.turnId !== e.turnId) {
      asked = null
      $.ui.status(undefined)
      $.ui.log('selfcompact: the compact that was asked for is dropped, because the turn did not end normally.')
      await record($, `dropped: the turn ended as "${e.reason}"`)
      return done
    }
    $.clock.after(FIRST_WAIT_MS, () => {
      void attempt($, 1)
    })
    return done
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    if (input.agentId !== undefined) return { deny: 'selfcompact: only the main conversation may use this tool.' }
    const action = typeof input.action === 'string' ? input.action : 'usage'
    const usage = await $.session.usage()
    const now = await $.clock.now()

    if (action === 'usage') return { result: describe(usage, now) }

    if (action === 'cancel') {
      const hadOne = asked !== null
      asked = null
      $.ui.status(undefined)
      if (hadOne) await record($, 'cancelled by the model')
      return { result: hadOne ? 'selfcompact: the waiting request is cancelled.' : 'selfcompact: nothing was waiting.' }
    }

    if (action !== 'request') {
      return { deny: `selfcompact: unknown action "${action}". Use usage, request or cancel.` }
    }

    const instructions = typeof input.instructions === 'string' ? input.instructions.trim() : ''
    const resume = typeof input.resume === 'string' ? input.resume.trim() : ''
    const isForced = input.force === true
    const percent = usage.context.percent

    if (instructions.length < MIN_TEXT || resume.length < MIN_TEXT) {
      return {
        deny: `selfcompact: "instructions" and "resume" are both needed, at least ${MIN_TEXT} characters each. Nothing is queued.`,
      }
    }
    if (compactions >= MAX_COMPACTIONS) {
      return { deny: `selfcompact: the limit of ${MAX_COMPACTIONS} compactions in a session is reached. Nothing is queued.` }
    }
    if (!isForced && percent !== undefined && percent < MIN_PERCENT) {
      return {
        deny: `selfcompact: the context is at ${percent}%, under ${MIN_PERCENT}%: too early to be worth it. Nothing is queued (force: true overrides).`,
      }
    }
    if (!isForced && lastCompactAt > 0 && now - lastCompactAt < MIN_GAP_MS) {
      return {
        deny: `selfcompact: the last compaction was ${Math.round((now - lastCompactAt) / 60000)} min ago, under ${MIN_GAP_MS / 60000} min. Nothing is queued (force: true overrides).`,
      }
    }
    if (mainTurnId === undefined) {
      return { deny: 'selfcompact: this turn began before the mod was loaded. Ask again in the next turn. Nothing is queued.' }
    }

    asked = { instructions, resume, turnId: mainTurnId, percent }
    $.ui.status('compact asked: it runs when this turn ends')
    await record($, `asked at ${percent ?? '?'}% of the context`)
    return {
      result:
        `selfcompact: noted, at ${percent ?? 'an unknown share'}${percent === undefined ? '' : '%'} of the context. ` +
        'End this turn now, with no further tool call. The compaction starts about two seconds after the turn ends, ' +
        'and your resume note is submitted when it has run. If another turn begins first, the request stands down.',
    }
  }).catch(() => {
    asked = null
    return { deny: 'selfcompact: the tool failed on its own error. Nothing is queued.' }
  })
}
