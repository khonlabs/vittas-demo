/**
 * No connection could be had, or it was lost, as each driver and database says it. The code that used it is not at
 * fault, so one outage, one broken network or one full pool is one issue however many places and routes run into it.
 */
const NO_CONNECTION = new RegExp(
  `^(?:${[
    // Node.js, undici, postgres.js and Bun name the address
    String.raw`(?:connect|getaddrinfo) E[A-Z_]+ \S`,
    String.raw`Connect Timeout Error \(attempted address`,
    String.raw`write CONNECT_TIMEOUT \S`,
    String.raw`Failed to connect to \S+:\d+$`,
    String.raw`(?:ECONNREFUSED: )?Unable to connect\. Is the computer able to access the url`,
    'Connection timeout after ',
    // A connection that Node.js, undici, Bun, postgres.js, node-redis, ioredis and mysql2 had and then lost
    String.raw`(?:read|write) (?:ECONNRESET|ECONNABORTED|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\b`,
    'socket hang up$',
    'other side closed$',
    'Client network socket disconnected before secure TLS connection was established',
    '(?:ECONNRESET: )?The socket connection was closed unexpectedly',
    String.raw`write CONNECTION_(?:CLOSED|ENDED|DESTROYED) \S`,
    'Socket closed unexpectedly$',
    String.raw`Connection is closed\.$`,
    'Connection lost: The server closed the connection',
    // pg and pg-pool
    'timeout exceeded when trying to connect$',
    'Connection terminated (?:unexpectedly|due to connection timeout)$',
    // PostgreSQL, which Java's driver puts a word before, and MySQL
    '(?:FATAL: )?sorry, too many clients already$',
    '(?:FATAL: )?remaining connection slots are reserved for ',
    '(?:FATAL: )?the database system is (?:starting up|shutting down|in recovery mode)$',
    '(?:FATAL: )?terminating connection due to administrator command$',
    'Too many connections$',
    // Knex and ioredis
    'Knex: Timeout acquiring a connection',
    'Reached the max retries per request limit ',
    // Go, whose HTTP client says the address first, then database/sql, pgx and go-redis
    String.raw`(?:\w+ "[^"]*": )?dial (?:tcp|udp|unix)[: ]`,
    String.raw`(?:\w+ "[^"]*": )?(?:read|write) (?:tcp|udp|unix) .*: (?:connection reset by peer|broken pipe)$`,
    String.raw`\w+ "[^"]*": (?:EOF|unexpected EOF|http: server closed idle connection)$`,
    'driver: bad connection$',
    'failed to connect to `',
    'redis: connection pool timeout$',
    // Java, as its SDK completes the message with the address, then HikariCP and the drivers of MySQL and PostgreSQL
    '(?:Connection refused|Connect timed out|HTTP connect timed out|No route to host|Could not connect)',
    String.raw`Unknown host: \S`,
    String.raw`\S+ - Connection is not available, request timed out after `,
    String.raw`Communications link failure\b`,
    String.raw`An I/O error occurred while sending to the backend\.`,
    'Unexpected end of file from server$',
    String.raw`HTTP/1\.1 header parser received no bytes$`,
    // What the operating system says about a connection that is gone, which Java, .NET and others pass on
    String.raw`(?:Connection reset|Broken pipe)\b`,
    'An existing connection was forcibly closed by the remote host',
    // Python, whose SDK completes the message in the same way, then what others send: psycopg, SQLAlchemy, redis-py,
    // Requests, HTTPX, aiohttp and the drivers of MySQL
    String.raw`(?:connection failed: )?connection to server at "`,
    "couldn't get a connection after ",
    '(?:consuming input failed: )?server closed the connection unexpectedly',
    String.raw`QueuePool limit of size \d+ overflow \d+ reached, `,
    String.raw`\[Errno -?\d+\] (?:${[
      'Connection refused|Connect call failed|Connection reset by peer|Broken pipe',
      'No route to host|Name or service not known|Temporary failure in name resolution',
    ].join('|')})`,
    String.raw`Error -?\d+ connecting to `,
    'Timeout connecting to server$',
    String.raw`Connection closed by server\.$`,
    'All connection attempts failed$',
    String.raw`(?:\('Connection aborted\.', .*)?Remote end closed connection without response`,
    'Server disconnected',
    String.raw`\((?:1040|2002|2003|2006|2013), `,
    // PDO has the number of the error in brackets when it could not connect. 08 is a lost connection and 57P a
    // database that is stopping or starting. Then MySQL, PostgreSQL, the client of Redis and curl.
    String.raw`SQLSTATE\[\w+\] \[\d+\] `,
    String.raw`SQLSTATE\[(?:08|57P)\w+\]: `,
    String.raw`SQLSTATE\[HY000\]: General error: (?:2006|2013|7 server closed|7 no connection)\b`,
    'php_network_getaddresses: ',
    '(?:read|write) error on connection',
    String.raw`cURL error (?:6|7|52|55|56|28: (?:Connection|Resolving|Failed to connect))\b`,
    // .NET, whose HTTP client has the address at the end, then Npgsql, MySqlConnector, SqlClient, the clients of Redis,
    // RabbitMQ and MongoDB
    String.raw`(?:Name or service not known|Resource temporarily unavailable|No such host is known\.?)(?: \(|$)`,
    String.raw`(?:\[WinError \d+\] )?No connection could be made because the target machine actively refused it`,
    'Unable to (?:read|write) data (?:from|to) the transport connection: ',
    'The response ended prematurely',
    'Exception while (?:reading from|writing to) (?:the )?stream$',
    'The connection pool has been exhausted, ',
    'Unable to connect to any of the specified MySQL hosts',
    String.raw`Connect Timeout expired\.`,
    'A network-related or instance-specific error occurred while establishing a connection to SQL Server',
    String.raw`Timeout expired\. +The timeout period elapsed prior to obtaining a connection from the pool`,
    'It was not possible to connect to the redis server',
    'UnableToConnect on ',
    'The message timed out in the backlog attempting to send because no connection became available',
    'No connection (?:is active/available|\\([^)]*\\) is active/available) to service this operation',
    'None of the specified endpoints were reachable$',
    'Connection failed, host ',
    String.raw`A timeout occurred after \S+ selecting a server$`,
  ].join('|')})`,
)

/** Says whether a dependency could not be reached, which is nothing that the code around the call can fix */
export const isWithoutConnection = (message: string) => NO_CONNECTION.test(message)
