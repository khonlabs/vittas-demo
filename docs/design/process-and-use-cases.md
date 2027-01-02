# Process and use cases

## Business process

When a backend has a problem, a small team usually reads the logs of one service after another. With Vittas they open an issue that was already detected and has its evidence attached.

```mermaid
flowchart TD
  A([The team releases a new version]) --> B[The app receives requests]
  B --> C[The adapter records framework steps as spans, reads the logs and measures the process]
  C --> D[Traces, logs and metrics are sent over OTLP]
  D --> E[Vittas assembles traces and counts every request]
  E --> F{Keep the full trace?}
  F -->|Failed, slow or sampled| G[Store all spans]
  F -->|Ordinary| H[Store the request summary only]
  G --> I[Look for issues]
  H --> I
  I --> J{Found an issue?}
  J -->|No| B
  J -->|Yes| K[Group into one issue with evidence]
  K --> L[Alert the team]
  L --> M[A developer opens the trace and the suspect deploy]
  M --> N[AI explains it and cites the evidence]
  N --> O[Fix the code and mark it resolved]
  O --> A
```

## Actors

| Actor | Role |
| --- | --- |
| Operator | The person who installed Vittas and created the first account. Manages the settings every organization shares and helps people who forgot their password |
| Owner | Deletes the organization and decides who else owns it. Whoever creates an organization owns it |
| Admin | Manages an organization: its people, projects, API keys, alert rules and their destinations, issues, AI key and monthly limit |
| Member | Anyone in the organization who only needs to look. Reads the data of every project, and changes nothing but whether alert emails reach them |
| Visitor | Someone without an account who opens the web app |
| Invitee | Someone with an invitation link, with or without an account |
| App with adapter | Sends traces, logs and metrics with the API key of a project |
| CI/CD | Reports deploys with their commit and author |
| AI provider | Gets evidence and returns an explanation or an answer. Used only by organizations that connected one. It can be a model the team runs itself |
| AI assistant | An app such as Claude or ChatGPT that a member connected. Reads the organizations that member chose for it, and changes nothing |

## Use case

```mermaid
flowchart LR
  Operator[Operator]
  Owner[Owner]
  Admin[Admin]
  Member[Member]
  Visitor[Visitor]
  Invitee[Invitee]
  Reader[Anyone with a public link]
  App[App with adapter]
  CI[CI/CD]
  AI[AI provider]
  Assistant[AI assistant]
  UC1([UC1 Install and create the first account])
  UC2([UC2 Invite members])
  UC3([UC3 Create a project and API keys])
  UC4([UC4 Connect an app])
  UC5([UC5 Send traces, logs and metrics])
  UC6([UC6 See the overview and requests])
  UC7([UC7 Open a trace waterfall])
  UC8([UC8 Compare before and after a deploy])
  UC9([UC9 Handle detected issues])
  UC10([UC10 Ask AI for an explanation])
  UC11([UC11 Set alert rules])
  UC12([UC12 Tune tail-based sampling])
  UC13([UC13 Report a deploy])
  UC14([UC14 Create an organization])
  UC15([UC15 Join with an invitation link])
  UC16([UC16 Set up email])
  UC17([UC17 Connect an AI key])
  UC18([UC18 Manage owners or delete the organization])
  UC19([UC19 Connect an AI assistant])
  UC20([UC20 Read issues and traces for a member])
  UC21([UC21 See the monthly usage])
  UC22([UC22 Set a monthly limit])
  UC23([UC23 Search logs])
  UC24([UC24 Follow a metric])
  UC25([UC25 Share an issue or a request])
  UC26([UC26 Open a public link])
  UC27([UC27 Manage destinations])
  UC28([UC28 Turn off alert emails])
  UC29([UC29 Check whether an address is up])
  UC30([UC30 Choose how long data is kept])
  UC31([UC31 Export everything and import it again])
  UC32([UC32 Sign up])
  UC33([UC33 Reset a forgotten password])
  UC34([UC34 Export an organization or a project])
  UC35([UC35 Import projects into an organization])
  UC36([UC36 Ask AI about an issue or a request])
  Operator --> UC1
  Operator --> UC16
  Operator --> UC30
  Operator --> UC31
  Owner --> UC18
  Admin --> UC2
  Admin --> UC3
  Admin --> UC4
  Admin --> UC9
  Admin --> UC10
  Admin --> UC11
  Admin --> UC12
  Admin --> UC17
  Admin --> UC22
  Admin --> UC25
  Admin --> UC27
  Admin --> UC29
  Admin --> UC34
  Admin --> UC35
  Admin --> UC36
  Member --> UC6
  Member --> UC7
  Member --> UC8
  Member --> UC14
  Member --> UC21
  Member --> UC23
  Member --> UC24
  Member --> UC28
  Visitor --> UC32
  Visitor --> UC33
  Invitee --> UC15
  Reader --> UC26
  App --> UC5
  CI --> UC13
  UC10 --> AI
  UC36 --> AI
  UC17 --> AI
  UC19 --> Assistant
  Assistant --> UC20
```

An owner can do everything an admin can, and an admin everything a member can. The operator, like everyone else, only sees the organizations they are in.

| Id | Use case | Before | Result |
| --- | --- | --- | --- |
| UC1 | Install and create the first account | `docker compose up -d` has run and there is no account yet | The account of the operator, signed in, and led to create an organization |
| UC2 | Invite members | Admin of the organization, and the email address of the person has been added | A link for that address. It works once, for 7 days, without setting up email |
| UC3 | Create a project and API keys | Admin of the organization | A project and a key that is shown once. The database only stores its hash |
| UC4 | Connect an app | An API key | The page changes by itself when the first trace arrives |
| UC5 | Send traces, logs and metrics | An API key that has not been revoked | The trace is counted as a request, and every log and metric is stored |
| UC6 | See the overview and requests | Data in the chosen time range | Traffic, latency and failure rate of all requests, not just the sampled ones. A range that ends now updates by itself until it is paused |
| UC7 | Open a trace waterfall | The full trace was kept | Time per framework layer, across services |
| UC8 | Compare before and after a deploy | Enough requests on both sides | Which routes got worse, and which layer is the cause |
| UC9 | Handle detected issues | An issue was detected | The issue is resolved or ignored. One whose problem has ended, other than an error, is resolved by itself. A resolved one opens again when it comes back |
| UC10 | Ask AI for an explanation | An admin connected an AI key for the organization | Every statement cites evidence that the user can open. Statements without evidence are not shown |
| UC11 | Set alert rules | Admin of the organization | The rule watches one project or all of them. The chosen destinations, such as everyone in the organization, hear about it when something new breaks or a value crosses its limit |
| UC12 | Tune sampling | A project | The effect on past traffic is shown before saving |
| UC13 | Report a deploy | An API key | Traces are linked to a commit. Without a report, Vittas detects the deploy from `service.version` |
| UC14 | Create an organization | Signed in. People without one see the app, but can do little else | A new organization that its creator owns and nobody else sees |
| UC15 | Join with an invitation link | A link that has not expired, and the invited email address | New people get an account and join in one step. People with an account press join |
| UC16 | Set up email | Operator, with an account at an email service or an SMTP server | Every organization can send alerts by email, new people confirm their address, and forgotten passwords are reset by email. The key or password is encrypted |
| UC17 | Connect an AI key | Admin of the organization | A real call was made before saving. Only this organization uses the key, which is encrypted and never shown again |
| UC18 | Manage owners or delete the organization | Owner of the organization. To delete it, all of its projects have been deleted or moved | Someone gains or loses the owner role, and one owner always remains. Or the organization is gone |
| UC19 | Connect an AI assistant | An assistant that supports MCP. On the web it needs an installation with HTTPS that is open to the internet | The member chose one or more of their organizations. The assistant is listed in their account, where they can change the choice or disconnect it at any time |
| UC20 | Read issues and traces for a member | The member allowed the assistant | Only the organizations that member chose and is still in, checked on every request. The assistant changes nothing |
| UC21 | See the monthly usage | Member of an organization that stored something | How much the organization or one of its projects stored, of what kind, and by which project, service and route |
| UC22 | Set a monthly limit | Admin of the organization | A message to the chosen destinations when a chosen share of the limit is reached. Data is still received above it |
| UC23 | Search logs | Logs in the chosen time range | Every line with a text or a level, whatever sampling kept. A line written during a request leads to the step that wrote it |
| UC24 | Follow a metric | Metrics in the chosen time range | Memory, processor use, garbage collection, database connections and the numbers an app counts itself, over time next to the deploys, split by service, process or attribute |
| UC25 | Share an issue or a request | Admin of the organization. Members can copy the link for their team, or the page as Markdown | A public link to a copy of the page. It works for 30 days, and an admin can delete it before that |
| UC26 | Open a public link | A link that has not expired and was not deleted | The page as it was when it was shared, without signing in and without attributes, names of people or anything else of the project |
| UC27 | Manage destinations | Admin of the organization | Webhooks and addresses that every rule and the monthly limit can use. A change counts for all of them |
| UC28 | Turn off alert emails | Member of an organization | Messages to everyone no longer reach this person. The rest of the team still gets them |
| UC29 | Check whether an address is up | Admin of the organization, and an address that the server of Vittas can reach | It is called every 1, 5 or 15 minutes. The page shows how long it was up, and a rule can send a message when it is down |
| UC30 | Choose how long data is kept | Operator | Telemetry that is older, or above the size limit, is deleted a day at a time. The page says how much that is before it is saved |
| UC31 | Export everything and import it again | Operator, or anyone while there is no account | One encrypted file with everything. A new or newer installation continues from it. Nothing changes when the file is wrong |
| UC32 | Sign up | `ALLOW_SIGN_UP` is not `false`. With email set up, the visitor can read the email of that address | An account, signed in, that sees no organization yet |
| UC33 | Reset a forgotten password | Email and `PUBLIC_URL` are set up | A link by email. It works once, for 24 hours |
| UC34 | Export an organization or a project | Admin of the organization | One encrypted file with the projects and what their apps sent, without people or secrets |
| UC35 | Import projects into an organization | Admin of the organization, with such a file and its password | The projects are added with their history, and apps with their old API key go on sending. What was there stays as it is |
| UC36 | Ask AI about an issue or a request | An admin connected an AI key for the organization | The answer says what is from the evidence, what is general knowledge and what the evidence can't tell. Everyone in the organization can read it |

## Status of an issue

```mermaid
stateDiagram-v2
  [*] --> open: detected for the first time
  open --> resolved: a user marks it resolved, or newer requests no longer have the problem
  open --> ignored: a user ignores it
  resolved --> open: happens again
  ignored --> open: a user opens it again
  resolved --> [*]
```
