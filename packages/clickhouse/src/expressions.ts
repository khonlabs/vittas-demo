import {
  compiled,
  param,
  type PredicateExpression,
  type PredicateLiteral,
  rawAs,
} from '@hypequery/clickhouse'

/* Expressions used in several selects. Column names come only from code. Never join user input here. */

/** A whole hand-written SQL statement, for nested queries that are harder to read with the builder. Values are still sent apart from the SQL through `param`. */
export { compiled, param, rawAs }

/** A moment as epoch ms, as the API uses */
export const epochMs = <Alias extends string>(column: string, alias: Alias) =>
  rawAs<number, Alias>(`toUnixTimestamp64Milli(${column})`, alias)

/** An estimate with constant memory, however many rows there are */
export const quantile = <Alias extends string>(level: number, column: string, alias: Alias) =>
  rawAs<number, Alias>(`quantileTDigest(${level})(${column})`, alias)

export const count = <Alias extends string>(alias: Alias, condition?: string) =>
  rawAs<number, Alias>(condition ? `countIf(${condition})` : 'count()', alias)

/**
 * Requests that did what they were asked to. Without a status, the caller left before the answer, so how long that
 * took says nothing about the app. Background jobs never have one.
 */
export const SUCCEEDED = "NOT failed AND status_code < 400 AND (status_code > 0 OR method = 'JOB')"

/**
 * A value to compare with a time column. hypequery sends a Date as DateTime64(3), which compares with every precision,
 * but its type accepts only strings, which ClickHouse cannot convert when the precision differs from the column.
 */
export const instant = (ms: number) => new Date(ms) as unknown as string

/** The part of hypequery's builder that a function for `where` needs. It works with every table that has the column. */
export type Predicates = {
  fn: (name: string, ...args: (PredicateExpression | PredicateLiteral)[]) => PredicateExpression
  raw: (sql: string) => PredicateExpression
  value: (value: string) => PredicateLiteral
}

/**
 * For `where`: a list that grows with the data. hypequery's own `in` sends every value as a parameter, and ClickHouse
 * refuses 1,000 of them in one query. This one sends the list as a single text, which has room for 3,000 IDs.
 */
export const longList = (column: string, operator: 'in' | 'notIn', values: string[]) => (is: Predicates) =>
  is.fn(
    operator,
    is.raw(column),
    is.fn('JSONExtract', is.value(JSON.stringify(values)), is.raw("'Array(String)'")),
  )
