/** What an app wrote can be in any language, and may be quoted */
const QUOTED = /`[^`]*`|"[^"]*"|“[^“”]*”/g
const FOREIGN = /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])\p{L}/gu
/** More than a sign such as Ω or a name needs */
const MAX_FOREIGN_LETTERS = 3

/** The rules that find contradictions and unsafe advice only read English, and would let everything else pass */
export const isInEnglish = (text: string) =>
  (text.replace(QUOTED, ' ').match(FOREIGN)?.length ?? 0) <= MAX_FOREIGN_LETTERS
