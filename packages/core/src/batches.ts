/**
 * Splits a list that grows with the data into parts that fit in one statement.
 * PostgreSQL takes 65,535 parameters, and ClickHouse a list of about 3,000 IDs.
 */
export const batchesOf = <T>(list: T[], size = 1000): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, index) =>
    list.slice(index * size, (index + 1) * size),
  )
