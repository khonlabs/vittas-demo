import { describe, expect, test } from 'bun:test'
import { describeSql } from './sql'

const textOf = (sql: string, system: string) => describeSql(sql, system).text

describe('the text of a statement', () => {
  test('values of every kind are removed, leaving only the shape of the query', () => {
    const sql = `SELECT "e-mail", total FROM orders WHERE name = 'O''Brien' AND total > 12.50 AND id = 0xFF`
    expect(textOf(sql, 'postgresql')).toBe(
      'SELECT "e-mail", total FROM orders WHERE name = ? AND total > ? AND id = ?',
    )
  })

  test('parameter positions and digits in names stay', () => {
    expect(textOf('SELECT col1 FROM table2 WHERE a = $1 AND b = $2', 'postgresql')).toBe(
      'SELECT col1 FROM table2 WHERE a = $1 AND b = $2',
    )
  })

  test('dollar-quoted text and PostgreSQL escapes do not leak', () => {
    expect(textOf(String.raw`SELECT $body$it's secret$body$, E'a\'secret', $$secret$$`, 'postgresql')).toBe(
      'SELECT ?, ?, ?',
    )
  })

  test.each(['mysql', 'mariadb'])(
    '%s uses double quotes for text, and a backslash does not end the text',
    (system) => {
      expect(
        textOf(String.raw`SELECT ${'`id`'} FROM t WHERE a = "secret" AND b = 'it\'s secret'`, system),
      ).toBe('SELECT `id` FROM t WHERE a = ? AND b = ?')
    },
  )

  test('numbers with _ between the digits are values, and names with digits are not', () => {
    expect(textOf('SELECT a_1 FROM t2 WHERE card = 4242_4242 AND b = 0xFF_FF', 'postgresql')).toBe(
      'SELECT a_1 FROM t2 WHERE card = ? AND b = ?',
    )
  })

  test('a comment inside a comment does not leave the rest of the first one', () => {
    expect(textOf('SELECT a /* by /* the */ jane */ FROM t', 'postgresql')).toBe('SELECT a')
    expect(textOf('SELECT a /* by * / jane */ FROM t', 'postgresql')).toBe('SELECT a FROM t')
  })

  test('comments are removed, and text without a closing quote counts as a value to the end', () => {
    expect(textOf(`SELECT 1 /* user=somchai */ -- secret\n FROM t WHERE a = 'secret`, 'postgresql')).toBe(
      'SELECT ? FROM t WHERE a = ?',
    )
  })

  test('MySQL comments with # are removed, but in PostgreSQL # is a JSON operator', () => {
    expect(textOf('SELECT 1 # user=somchai\n FROM t', 'mysql')).toBe('SELECT ? FROM t')
    expect(textOf('SELECT data #> $1 FROM t', 'postgresql')).toBe('SELECT data #> $1 FROM t')
  })

  test('a statement that was seen before is read by the rules of the database it goes to now', () => {
    const sql = 'SELECT "secret" FROM t'
    expect(textOf(sql, 'postgresql')).toBe(sql)
    expect(textOf(sql, 'mysql')).toBe('SELECT ? FROM t')
    expect(textOf(sql, 'postgresql')).toBe(sql)
  })

  test('a very long query does not hang the app', () => {
    const startedAt = performance.now()
    textOf(`INSERT INTO t VALUES ${"('x''y', 1), ".repeat(50_000)}`, 'postgresql')
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  })
})

describe('the name of a statement', () => {
  test.each([
    ['select * from public."orders" where id = ?', 'SELECT orders'],
    ['INSERT INTO orders (id) VALUES (?)', 'INSERT orders'],
    ['UPDATE ONLY orders SET a = ?', 'UPDATE orders'],
    ['CREATE TABLE IF NOT EXISTS orders (id int)', 'CREATE orders'],
    ['SELECT EXTRACT(HOUR FROM created_at) FROM orders', 'SELECT orders'],
    ['BEGIN', 'BEGIN'],
    ['', ''],
  ])('%s', (sql, summary) => {
    expect(describeSql(sql, 'postgresql').name).toBe(summary)
  })
})
