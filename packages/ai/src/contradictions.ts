import { type Blamed, type Fact, type Facts, type Requests, textOf } from './facts'
import { namesIn } from './names'
import { matches, quantitiesIn, type Quantity } from './quantities'

/*
 * Finds statements that use the right numbers and names to say something else than the evidence: before and after
 * swapped, the wrong direction, a denial, or the wrong deploy. The facts are written by us, so the same few rules
 * read them and the claims. A rule only speaks up when it finds its words, and nothing here understands the rest.
 */

const sentencesIn = (text: string) => text.split(/(?<=[.!?])\s+/)

/** Where a number belongs in a change */
type Role = 'before' | 'after' | 'difference'

const FILLERS = /(?:\b(?:about|around|roughly|nearly|almost|only|just|an?|the|average|of)\b|[\s~≈(`])+$/i
const DIFFERENCE = /\b(?:by|up|down|extra|additional)$/i
const FROM = /\b(?:from|than|versus|vs|instead of|(?:compared|relative) (?:to|with)|back to)$/i
const NOT_A_CHANGE = /\b(?:up|similar|close|equal|next|due|according|add\w*) to$/i
const TO = /\b(?:to|reach(?:ed|es|ing)|hit)$/i
/** Words that say when the number right in front of them was measured. "Before answering" says nothing about the deploy. */
const WAS_RIGHT =
  /^(?:\s+(?!and\b|but\b|while\b|or\b)[a-z]+){0,4}\s+(?:before(?!\s+\w+ing\b)|previously|normally|usually|earlier|originally)\b/i
const IS_RIGHT =
  /^(?:\s+(?!and\b|but\b|while\b|or\b)[a-z]+){0,4}\s+(?:after(?!\s+\w+ing\b)|now|today|since)\b/i
const WAS_LEFT =
  /\b(?:(?:normal|usual|previous|original)(?:ly)?\b[^.;,\d]{0,25}|used to (?:be|take|need|wait)|before the (?:deploy|release|update|change)\b[^.;\d]{0,60})$/i
const IS_LEFT =
  /\b(?:(?:now|today|since then)\b[^.;,\d]{0,40}|(?:after|since) the (?:deploy|release|update|change)\b[^.;\d]{0,60})$/i

/** "12 minutes before the first error" is a distance in time. Nothing that we compare takes minutes. */
const MINUTE = 60_000

function roleOf(text: string, { start, end, scale }: Quantity): Role | null {
  if (scale >= MINUTE) return null
  const left = text.slice(Math.max(0, start - 80), start).replace(FILLERS, '')
  const right = text.slice(end, end + 60)
  if (DIFFERENCE.test(left) || /^ (?:change|increase|decrease|rise|drop)\b/i.test(right)) return 'difference'
  if (FROM.test(left)) return 'before'
  if (NOT_A_CHANGE.test(left)) return null
  if (TO.test(left)) return 'after'
  if (WAS_RIGHT.test(right)) return 'before'
  if (IS_RIGHT.test(right)) return 'after'
  if (WAS_LEFT.test(left)) return 'before'
  return IS_LEFT.test(left) ? 'after' : null
}

const withRoles = (text: string) =>
  quantitiesIn(text)
    // "5 times more than before" compares two values and is neither of them
    .filter(({ unit }) => unit !== 'times')
    .map((quantity) => ({ quantity, role: roleOf(text, quantity) }))

/** Numbers that are in the facts, but on the other side of the change */
function swappedIn(text: string, facts: string) {
  const known = withRoles(facts)
  return withRoles(text).flatMap(({ quantity, role }) => {
    if (role === null || role === 'difference') return []
    const roles = known.filter((item) => matches(quantity, item.quantity)).map((item) => item.role)
    const isSwapped = roles.length > 0 && roles.every((other) => other !== null && other !== role)
    return isSwapped ? [`${quantity.text} is not the value ${role}`] : []
  })
}

const UP =
  /\b(?:increas\w*|r[io]se[ns]?|rising|jump\w*|gr[eo]w\w*|climb\w*|spik\w*|surg\w*|slow(?:ed|er|s|ing|down)|longer|higher|worse\w*|degrad\w*|(?:went|goes|gone) up(?= (?:from|by|to)\b))\b/i
const DOWN =
  /\b(?:decreas\w*|fell|fall(?:s|en|ing)?|drop(?:s|ped|ping)?|declin\w*|reduc\w*|shr[aiu]nk\w*|faster|quicker|sooner|s(?:ped|peeds) up|shorter|lower(?:ed|s)?|improv\w*|recovered|(?:went|goes|gone) down(?= (?:from|by|to)\b))\b(?!\s+(?:back|through|connection))/i
/** When one of these goes down, things got worse, so it says the same as the evidence */
const LOSS =
  /\b(?:performance|throughput|stability|reliability)\s+(?:\w+\s+)?(?:decreased|fell|dropped|declined)\b|\b(?:decrease|fall|drop|decline|reduction) in (?:\w+ )?(?:performance|throughput|stability|reliability)\b/gi

const STAYED =
  /\b(?:stay(?:ed|s)?|remain(?:ed|s)?|is|are|was|were) (?:about |exactly )?(?:the same|unchanged|stable|steady|constant)\b/i

/** Words that send the measured change the other way, or deny it */
function wrongWay(text: string, trends: Fact['trend'][]) {
  const known = new Set(trends)
  const [up, down] = [UP.exec(text), DOWN.exec(text.replace(LOSS, ''))]
  return [
    ...(up && known.size > 0 && !known.has('up') ? [`it went down, not "${up[0]}"`] : []),
    ...(down && known.size > 0 && !known.has('down') ? [`it went up, not "${down[0]}"`] : []),
    ...(known.size > 0 && STAYED.test(text) ? ['it changed'] : []),
  ]
}

const DENIAL =
  /\b(?:not(?! only\b)|never|no(?! (?:more|less|fewer|later) than\b)|none|nothing|nobody|neither|nor|cannot)\b|n['’]t\b/gi
/** "May not" and "could be" leave it open. "Could not" says that it failed. */
const HEDGE =
  /\b(?:may|might|likely|unlikely|probably|possibly|perhaps|maybe|suggest\w*|appears?|seems?|unclear|whether|if|(?:could|would|can|should)(?!\s+not|n['’]t))\b/i
const NOT_KNOWN = /^\W*(?:clear|certain|sure|known|necessarily)\b/i
/** Messages that say something is missing without the word "not" */
const ABSENCE =
  /\b(?:undefined|null|nil|missing|unavailable|invalid|empty|refused|failed|without|unexpected)\b/i
const DOUBLE_DENIAL =
  /^\W*(?:really |actually |longer )?(?:undefined|null|nil|missing|unavailable|invalid|empty|unlikely|slow\w*|fail\w*)\b|\bwithout\b/i
const SMALL_WORDS = new Set('been being have does this that from with when then than into'.split(' '))
const MAX_DENIED = 4
const STEM = 5

const stemsOf = (text: string) =>
  (text.toLowerCase().match(/[a-z]{4,}/g) ?? [])
    .filter((word) => !SMALL_WORDS.has(word))
    .map((word) => word.slice(0, STEM))

const FAILED_ITSELF = /^It failed\b/
/** What a step or a request that failed did not do */
const NOT_DONE = 'succeed, complete or finish'

/** What the evidence itself says is not there, such as "Cannot read properties of undefined" */
function absencesIn(cited: Fact[]) {
  const denies = (sentence: string) => sentence.search(DENIAL) >= 0
  const facts = cited.flatMap(({ fact }) => sentencesIn(fact))
  const measured = [
    ...facts.filter(denies),
    ...(facts.some((fact) => FAILED_ITSELF.test(fact)) ? [NOT_DONE] : []),
  ]
  const messages = cited
    .flatMap(({ fromApp }) => fromApp.flatMap(sentencesIn))
    .filter((sentence) => denies(sentence) || ABSENCE.test(sentence))
  return new Set([...measured, ...messages].flatMap(stemsOf))
}

type Denial = { text: string; before: string; after: string }

const denialsIn = (sentence: string): Denial[] =>
  [...sentence.matchAll(DENIAL)].map(({ 0: word, index }) => ({
    text: sentence.slice(index, index + 40).trim(),
    before: sentence.slice(0, index),
    after: sentence.slice(index + word.length).split(/[,;:]/)[0]!,
  }))

/**
 * Evidence says what was measured. That something is not so can rarely be seen in it, so a denial only passes
 * as a guess or when a fact denies the same thing.
 */
function unfoundedDenials(text: string, cited: Fact[], deploy: Blamed | null) {
  const absences = absencesIn(cited)
  const isFounded = (sentence: string) => (denial: Denial) => {
    if (DOUBLE_DENIAL.test(denial.after)) return false
    if (NOT_KNOWN.test(denial.after) || HEDGE.test(denial.before) || clearsChange(sentence, deploy))
      return true
    return stemsOf(denial.after)
      .slice(0, MAX_DENIED)
      .some((stem) => absences.has(stem))
  }
  return sentencesIn(text).flatMap((sentence) =>
    denialsIn(sentence)
      .filter((denial) => !isFounded(sentence)(denial))
      .map((denial) => `nothing says "${denial.text}"`),
  )
}

export const NO_SUSPECT = 'nothing links this to a deploy'

/** "The connection is never released" is about something else */
const DEPLOY =
  /\b(?:deploy\w*|roll(?:ed)?[\s-]?out|went live|shipped|(?:the|this|a) release(?! of)|(?:new|newest|latest|recent|last) (?:version|code|release|feature|change|update))\b/i
const NOT_CHANGED = /(?:\b(?:not|never|nothing|no)\b|n['’]t\b)[^.,;]{0,12}\b(?:chang|touch|modif|edit)/i
const CLEARED =
  /(?:\b(?:not|never|no|cannot|unlikely|nothing|neither)\b|n['’]t\b)[^.,;]{0,30}\b(?:caus|respons|relat|chang|touch|modif|source|reason|explain|affect|introduc|blam|link|connect|due|from|involv|in the|to do)|\bunrelated\b|\brul(?:ed|es) out\b/i

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const naming = (name: string) => new RegExp(`(?<![\\w.])${escaped(name)}(?![\\w-]|\\.\\w)`, 'gi')

/** A route such as `POST /deploys` is a name and says nothing about a deploy */
const isAboutDeploy = (sentence: string, deploy: Blamed | null) =>
  DEPLOY.test(namesIn(sentence).rest) ||
  [deploy?.version, deploy?.commit].some((name) => name && sentence.search(naming(name)) >= 0)

/** That a deploy did not change what failed is the one thing we know that did not happen */
const clearsChange = (sentence: string, deploy: Blamed | null) =>
  deploy?.changedInStack?.length === 0 && isAboutDeploy(sentence, deploy) && NOT_CHANGED.test(sentence)

const SURE =
  /\b(?:confirm\w*|prove[ns]?|proof|certain(?:ly)?|definitely|clearly|obviously|surely|undoubtedly|without (?:a |any )?doubt|no doubt|for sure)\b/i
const CHANGED_WHAT_FAILED = new RegExp(
  ['chang|edit|modif|touch|rewr', 'code|file|line|function', 'fail|throw|threw|crash|broke']
    // In any order, as in "the file that failed was changed"
    .map((stems) => String.raw`(?=.*\b(?:${stems}))`)
    .join(''),
  'i',
)
const REPLACED_LEFT =
  /\b(?:from|replac\w+|before|previous(?:ly)?|than|older|earlier|last|instead of|(?:back|revert\w*|return\w*|compared|relative) (?:to|with)|with)(?:\s+(?:the|version|release))*\s*[`"'(]*$/i
const REPLACED_RIGHT = /^[`"')]*\s*(?:to\b|was\b|before\b)/i

const WENT_WELL = /\b(?:succeed\w*|success\w*|handled|(?:were|was) (?:fine|ok(?:ay)?)|went (?:well|fine))\b/gi
const FAILED = /\bfail(?:ed|s|ing)?\b/gi
const OUT_OF = /\b(?:out )?of (?:the |all )?\d[\d,]*/gi

/** Requests that failed are called fine, or the other way around */
function wrongOutcome(text: string, { total, failed }: Requests) {
  const fine = total - failed
  return sentencesIn(text.replace(OUT_OF, '')).flatMap((sentence) => {
    const counts = quantitiesIn(sentence).filter(
      ({ unit, value }) => (unit === null || unit === 'count') && [total, failed, fine].includes(value),
    )
    const wrong = (words: RegExp, right: number) =>
      [...sentence.matchAll(words)].flatMap(({ 0: word, index }) => {
        const away = ({ start, end }: Quantity) => Math.max(start - index - word.length, index - end)
        const [nearest] = counts.toSorted((a, b) => away(a) - away(b))
        return nearest && nearest.value !== right ? [`${right} of ${total} requests ${word}`] : []
      })
    return [...wrong(WENT_WELL, fine), ...wrong(FAILED, failed)]
  })
}

/** What a statement gets wrong about deploys. Without a suspect, every one that blames a deploy is wrong. */
function wrongAboutDeploy(text: string, deploy: Blamed | null) {
  const blaming = sentencesIn(text).filter((part) => isAboutDeploy(part, deploy) && !CLEARED.test(part))
  if (!deploy) return blaming.length > 0 ? [NO_SUSPECT] : []
  const { version, previousVersion, changedInStack } = deploy
  const problems: string[] = []
  if (changedInStack?.length === 0) {
    if (blaming.some((part) => SURE.test(part))) problems.push('the deploy is only a suspect')
    if (blaming.some((part) => CHANGED_WHAT_FAILED.test(part)))
      problems.push('the stack trace has no file that it changed')
  }
  const isReplaced = ({ 0: name, index }: RegExpExecArray) =>
    REPLACED_LEFT.test(text.slice(0, index)) || REPLACED_RIGHT.test(text.slice(index + name.length))
  if (previousVersion && ![...text.matchAll(naming(previousVersion))].every(isReplaced))
    problems.push(`${previousVersion} is the version that ${version} replaced`)
  return problems
}

type Evidence = Pick<Facts, 'headline' | 'evidence' | 'deploy' | 'requests'>

/** What `text` says that the facts it cites contradict, or that nobody can know from them */
export function contradictionsIn(
  text: string,
  cited: Fact[],
  { headline, evidence, deploy, requests }: Evidence,
) {
  const facts = [headline, ...cited.map(textOf)].join('\n')
  const trendsIn = (items: Fact[]) => items.map(({ trend }) => trend).filter((trend) => trend !== null)
  const trends = trendsIn(cited)
  return [
    ...new Set([
      ...swappedIn(text, facts),
      // A statement that only cites the deploy can still say which way the measured value went
      ...wrongWay(text, trends.length > 0 ? trends : trendsIn(evidence)),
      ...unfoundedDenials(text, cited, deploy),
      ...wrongAboutDeploy(text, deploy),
      ...(requests ? wrongOutcome(text, requests) : []),
    ]),
  ]
}
