# Sequence diagrams

## From install to the first trace

```mermaid
sequenceDiagram
  actor User as Installer
  participant Docker as Docker Compose
  participant Migrate as migrate
  participant Web as web
  participant DB as PostgreSQL
  participant Ingest as ingest
  participant App as User's app
  User->>Docker: docker compose up -d
  Docker->>Migrate: start when the databases are ready
  Migrate->>Migrate: create the secret if there is none
  Migrate->>DB: create tables
  Docker->>Web: start when migrate has succeeded
  User->>Web: open http://localhost:4319
  Web->>DB: is there an account yet
  DB-->>Web: no
  Web-->>User: sign-up page
  User->>Web: name, email and password
  Web->>DB: create the account of the operator, under a lock
  Web-->>User: signed in, name an organization
  User->>Web: organization name
  Web->>DB: create the organization that they own
  Web-->>User: name a project
  User->>Web: project name and framework
  Web->>DB: create the project and API key
  Web-->>User: code with the key filled in, and start waiting for a trace
  User->>App: paste the code and run it
  App->>Ingest: POST /v1/traces
  Ingest-->>App: 200
  Web-->>User: your first trace is here, open it
```

## Signing up

```mermaid
sequenceDiagram
  actor Visitor as Visitor
  participant Web as web
  participant DB as PostgreSQL
  participant Mail as Email service
  Visitor->>Web: name, email and password
  Web->>DB: is there an account yet, and does this email have one
  alt sign-up is turned off and this is not the first account
    Web-->>Visitor: ask for an invite link
  else email is set up and this is not the first account
    Web->>DB: save the hash of a code for this email
    Web->>Mail: send the code
    Web-->>Visitor: enter the code
    Visitor->>Web: name, email, password and code
    Web->>DB: count the try, then compare the code
    Web->>DB: create the account and delete the code in one transaction
  else
    Web->>DB: create the account
  end
  Web-->>Visitor: signed in, name an organization or look around first
```

Nothing about the account is saved before the code is right, so the password is sent twice and never waits in the database.

## Inviting a friend to an organization

```mermaid
sequenceDiagram
  actor Admin as Owner or admin
  actor Friend as Friend
  participant Web as web
  participant DB as PostgreSQL
  Admin->>Web: add the friend's email and pick a role
  Web->>DB: save the invitation, one row per email
  Web->>Web: sign the invitation ID with the secret to make a link
  Web-->>Admin: the friend's row with a copy link button
  Admin->>Friend: send the link in chat
  Friend->>Web: open the link
  Web->>DB: if the signature is right, find an invitation that has not expired
  alt this email has no account yet
    Friend->>Web: name and password
    Web->>DB: delete the invitation, create the account and join in one transaction
  else it has an account
    Friend->>Web: sign in and press join
    Web->>DB: delete the invitation and join in one transaction
  end
  Web-->>Friend: overview of the organization's projects
```

The invitation is deleted before joining, so two clicks at once only succeed once. An account whose email differs from the invitation can't use the link.

## Receiving traces and tail-based sampling

```mermaid
sequenceDiagram
  participant SDK as SDK in the app
  participant API as OTLP receiver
  participant Keys as API key cache
  participant Buffer as TraceBuffer
  participant Core as Trace assembler
  participant Writer as BatchWriter
  participant CH as ClickHouse
  SDK->>API: POST /v1/traces
  API->>Keys: find the project by key
  Keys-->>API: project and sampling policy
  alt held data has reached the memory ceiling
    API-->>SDK: 503, send again in 5 seconds
  else there is room
    API->>Buffer: add spans
    API-->>SDK: 200
  end
  loop every 500 ms
    Buffer->>Buffer: find traces that are complete or have waited long enough
    Buffer->>Core: the whole trace
    Core->>Core: self time, request summary, fingerprint
    Core->>Core: decide sampling
    Core->>Writer: every row of requests and exceptions
    Core->>Writer: spans only for traces that are kept
  end
  loop until it is written
    Writer->>CH: INSERT the whole batch with the same token
    CH-->>Writer: success, or no answer
  end
```

Logs and metrics are written without waiting, because each line and each point is complete on its own.

```mermaid
sequenceDiagram
  participant App as App code
  participant SDK as SDK in the app
  participant API as OTLP receiver
  participant Writer as BatchWriter
  participant CH as ClickHouse
  participant Web as web
  actor Dev as Developer
  App->>SDK: console.error during a request
  SDK->>SDK: hide secrets, add the trace and the step
  SDK->>API: POST /v1/logs, every second
  SDK->>API: POST /v1/metrics, every 30 seconds
  API->>Writer: one row per line and per point
  API-->>SDK: 200
  Writer->>CH: INSERT the whole batch with the same token
  Dev->>Web: open a log
  Web->>CH: find it by time, level and text
  Dev->>Web: open the request that wrote it
  Web->>CH: read the trace and all of its logs
  Web-->>Dev: the timeline, at the step that wrote the log
```

## Grouping errors and reopening them when they happen again

```mermaid
sequenceDiagram
  participant Ingest as ingest
  participant CH as ClickHouse
  participant Worker as worker
  participant PG as PostgreSQL
  participant Web as web
  actor Dev as Developer
  Ingest->>CH: exceptions with their fingerprint
  CH->>CH: a materialized view groups them into error_groups
  loop every 10 seconds
    opt a long request ended, and errors in it arrived before that
      Worker->>CH: store their route and what they did
    end
    Worker->>CH: read all groups
    Worker->>PG: read the saved issues and the fingerprints that lead to them
    Worker->>CH: read the stack of each new fingerprint
    Worker->>PG: what was said at the same place before?
    opt several issues turn out to be the same error
      Worker->>PG: make them one
    end
    Worker->>PG: which deploy came before the errors with something new?
    Worker->>CH: count the requests before and after it that went well
    alt this error has no issue yet
      Worker->>PG: create an issue with evidence
    else resolved, and it happened after that
      Worker->>PG: reopen it with the deploy that brought it back
    else still open or ignored
      Worker->>PG: update when it was last seen
    end
  end
  Dev->>Web: open the issues page
  Web->>CH: groups and counts of the last 24 hours
  Web->>PG: status and suspected deploy
  Web-->>Dev: open errors
  Dev->>Web: resolve it
  Web->>PG: status, who resolved it and when
```

## Comparing before and after a deploy, then raising an issue

```mermaid
sequenceDiagram
  participant Worker as worker
  participant CH as ClickHouse
  participant PG as PostgreSQL
  participant Web as web
  actor Dev as Developer
  loop every minute
    Worker->>PG: read deploys and issues still being watched
    loop each deploy of the last 24 hours
      Worker->>CH: requests on the old and new version, by route
      CH-->>Worker: counts, share of failures and distribution of time
      alt too few requests to compare
        Worker->>CH: look further, up to the neighboring deploys, and compare again
      else sure that it got worse
        Worker->>CH: requests in short slices, to see when the route suddenly changed
        Worker->>CH: compare again, only right before and right after the deploy
        Worker->>CH: how much the route went up and down by itself in the 7 days before
        Worker->>CH: find the step or error that grew, from traces
      end
    end
    Worker->>CH: find repeated queries and slow external services
    Worker->>PG: create, update or reopen issues with evidence, and resolve those whose problem has ended
  end
  Dev->>Web: open the issues page
  Web->>PG: issues, evidence and suspected deploys
  Web-->>Dev: open issues, grouped by deploy
  Dev->>Web: open the suspected deploy
  Web->>CH: compare before and after with the worker's own logic
  Web-->>Dev: the routes that changed and the layer behind it
```

## Explaining an issue with evidence

```mermaid
sequenceDiagram
  actor Dev as Developer
  participant Web as web
  participant PG as PostgreSQL
  participant Worker as worker
  participant AI as AI provider
  Dev->>Web: open an issue and ask for an explanation
  Web->>Web: for an error, count the last 24 hours and read the last logs
  Web->>PG: create a pending request with a copy of the evidence
  Worker->>PG: pick up the pending request
  Worker->>AI: send only evidence with IDs E1, E2, without personal values
  AI-->>Worker: statements that cite evidence IDs
  Worker->>Worker: check numbers, names, contradictions and advice against the evidence
  opt no statement with evidence is left
    Worker->>AI: say which statements failed and ask once more
    AI-->>Worker: new statements
  end
  Worker->>PG: save only the statements that passed
  Web-->>Dev: an explanation where every statement opens its evidence
```

A question in the chat about an issue or a request goes the same way, as a `chat_question`. Its evidence also has the steps and the last logs of the request, and it is sent with the questions and answers before it. See [Questions](../wiki/explanations.md#questions).

## An AI assistant connects and reads

```mermaid
sequenceDiagram
  actor Dev as Member
  participant Assistant as AI assistant
  participant Web as web
  participant PG as PostgreSQL
  Dev->>Assistant: add the MCP address of Vittas
  Assistant->>Web: POST /mcp without a token
  Web-->>Assistant: 401 with the address of the description
  Assistant->>Web: read how to ask for access
  Assistant->>Web: introduce itself with its own document, or register
  Assistant->>Dev: open the sign-in page of Vittas in the browser
  Dev->>Web: sign in, choose organizations and allow the assistant
  Web->>PG: save the consent and the organizations
  Web-->>Assistant: a code, through the browser
  Assistant->>Web: exchange the code for tokens
  loop every question
    Assistant->>Web: call a tool with the access token
    Web->>PG: is the assistant still allowed, and for which organizations of the user?
    Web-->>Assistant: the answer, only from projects in those organizations
  end
  Note over Assistant,Web: The access token lasts an hour. The assistant renews it without the user until they disconnect it
```

## Alerts

```mermaid
sequenceDiagram
  participant Worker as worker
  participant CH as ClickHouse
  participant PG as PostgreSQL
  participant Out as Webhook or email service
  loop every 30 seconds
    Worker->>PG: read active rules, the projects each one watches, and the latest incidents
    Worker->>CH: the requests of each project for every settled minute not evaluated yet
    alt above the limit for certain and no open incident
      Worker->>PG: open an incident and queue a message for each receiver in one transaction
    else below the limit for 5 minutes
      Worker->>PG: close the incident and queue a message for each receiver in one transaction
    end
  end
  loop every time issues are found
    Worker->>PG: save the issues and, for each rule about them, that they have to be told, in one transaction
  end
  loop every 5 seconds
    Worker->>PG: read the issues waiting for a rule that told nothing about the project in the last 5 minutes
    Worker->>PG: queue one message about all of them for each receiver, and mark them as told in one transaction
  end
  loop every 5 seconds
    Worker->>PG: reserve messages that are due for 30 seconds
    Note over Worker,PG: A message to someone who left or turned the emails off is dropped
    Worker->>Out: send the message with a fixed ID
    alt delivered
      Worker->>PG: save when it was sent
    else failed
      Worker->>PG: save why, and schedule another try with a longer wait
    end
    Note over Worker,PG: If the worker stops before saving the result, the reservation runs out and the message is sent again with the same ID
  end
```
