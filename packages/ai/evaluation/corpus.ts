import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Subject } from '../src/facts'
import type { Statements } from '../src/review'
import issues from './issues.json'

/** Issues that detectors found in the three simulated systems, saved by `collect.ts` */
export const ISSUES = issues as Subject[]

/** Raw answers before the check. `answers` has the same order as `ISSUES`, and null means no answer yet. */
export type Recording = {
  model: string
  answers: ({
    content: Statements
    inputTokens: number
    outputTokens: number
    tookMs: number
  } | null)[]
}

const FOLDER = join(import.meta.dir, 'answers')
const fileOf = (model: string) => join(FOLDER, `${model.replace(/[^\w.-]/g, '-')}.json`)
const read = (file: string): Recording => JSON.parse(readFileSync(file, 'utf8'))

export const recordings = () => readdirSync(FOLDER).map((name) => read(join(FOLDER, name)))

export const recordingOf = (model: string): Recording =>
  existsSync(fileOf(model)) ? read(fileOf(model)) : { model, answers: ISSUES.map(() => null) }

export const saveRecording = (recording: Recording) =>
  writeFileSync(fileOf(recording.model), JSON.stringify(recording, null, 1))
