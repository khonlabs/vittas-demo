# ER diagram

PostgreSQL holds what people edit and the state of background work. ClickHouse holds telemetry, which is only ever added. `project_id`, `route_id` and `fingerprint` connect the two sides without foreign keys between the databases.

## PostgreSQL

```mermaid
erDiagram
  user {
    uuid id PK
    text name
    text email UK
    boolean email_verified
    text image
    boolean is_operator
    timestamptz created_at
    timestamptz updated_at
  }
  session {
    uuid id PK
    uuid user_id FK
    text token UK
    timestamptz expires_at
    text ip_address
    text user_agent
    timestamptz created_at
    timestamptz updated_at
  }
  account {
    uuid id PK
    uuid user_id FK
    text account_id
    text provider_id
    text access_token
    text refresh_token
    text id_token
    timestamptz access_token_expires_at
    timestamptz refresh_token_expires_at
    text scope
    text password
    timestamptz created_at
    timestamptz updated_at
  }
  verification {
    uuid id PK
    text identifier
    text value
    timestamptz expires_at
    timestamptz created_at
    timestamptz updated_at
  }
  email_code {
    text email PK
    text code_hash
    integer attempts
    timestamptz expires_at
    timestamptz created_at
  }
  organization {
    uuid id PK
    text name
    timestamptz created_at
    timestamptz updated_at
  }
  organization_member {
    uuid organization_id PK, FK
    uuid user_id PK, FK
    organization_role role
    boolean alert_emails
    timestamptz created_at
  }
  invitation {
    uuid id PK
    uuid organization_id FK
    text email
    organization_role role
    uuid created_by FK
    timestamptz expires_at
    timestamptz created_at
  }
  project {
    uuid id PK
    uuid organization_id FK
    text slug UK
    text_array former_slugs
    text name
    sample_status sample
    text_array health_check_paths
    uuid created_by FK
    timestamptz created_at
    timestamptz updated_at
  }
  api_key {
    uuid id PK
    uuid project_id FK
    text name
    text prefix
    text key_hash UK
    uuid created_by FK
    timestamptz created_at
    timestamptz last_used_at
    timestamptz revoked_at
  }
  sampling_policy {
    uuid project_id PK, FK
    boolean keep_errors
    integer slow_ms
    double baseline_percent
    timestamptz updated_at
  }
  deployment {
    uuid id PK
    uuid project_id FK
    text service
    text environment
    text version
    deployment_source source
    text commit_sha
    text message
    text author
    text_array files_changed
    timestamptz deployed_at
    timestamptz created_at
  }
  issue {
    uuid id PK
    uuid project_id FK
    issue_kind kind
    text fingerprint
    text title
    issue_status status
    text service
    text environment
    text route_id
    error_impact impact
    jsonb evidence
    uuid suspect_deployment_id FK
    timestamptz first_seen_at
    timestamptz last_seen_at
    timestamptz resolved_at
    uuid resolved_by FK
    boolean recovered
    timestamptz reopened_at
    timestamptz worsened_at
    timestamptz created_at
    timestamptz updated_at
  }
  error_fingerprint {
    uuid project_id PK, FK
    text fingerprint PK
    uuid issue_id FK
    integer method
    text place
    jsonb wording
    timestamptz created_at
  }
  issue_explanation {
    uuid id PK
    uuid issue_id FK
    explanation_status status
    text provider
    text model
    jsonb evidence
    jsonb content
    text error
    integer input_tokens
    integer output_tokens
    uuid requested_by FK
    timestamptz created_at
    timestamptz completed_at
  }
  chat_question {
    uuid id PK
    uuid project_id FK
    uuid issue_id FK
    text trace_id
    text text
    question_status status
    text provider
    text model
    jsonb evidence
    jsonb answer
    text error
    integer input_tokens
    integer output_tokens
    uuid asked_by FK
    timestamptz created_at
    timestamptz completed_at
  }
  destination {
    uuid id PK
    uuid organization_id FK
    destination_kind kind
    text name
    text target
    uuid created_by FK
    timestamptz created_at
    timestamptz updated_at
  }
  alert_rule {
    uuid id PK
    uuid organization_id FK
    uuid project_id FK
    text name
    jsonb condition
    boolean enabled
    timestamptz watching_since
    uuid created_by FK
    timestamptz created_at
    timestamptz updated_at
  }
  alert_rule_destination {
    uuid rule_id PK, FK
    uuid destination_id PK, FK
  }
  alert_incident {
    uuid id PK
    uuid rule_id FK
    uuid project_id FK
    uuid check_id FK
    timestamptz started_at
    timestamptz ended_at
    double peak_value
  }
  alert_notice {
    uuid id PK
    uuid rule_id FK
    uuid project_id FK
    uuid incident_id FK
    alert_event event
    jsonb notice
    timestamptz created_at
  }
  alert_issue {
    uuid id PK
    uuid rule_id FK
    uuid issue_id FK
    uuid notice_id FK
    timestamptz created_at
  }
  delivery {
    uuid id PK
    uuid alert_notice_id FK
    uuid usage_notice_id FK
    uuid destination_id FK
    uuid user_id FK
    delivery_status status
    integer attempts
    timestamptz next_attempt_at
    text last_error
    timestamptz sent_at
    timestamptz created_at
  }
  uptime_check {
    uuid id PK
    uuid project_id FK
    text url
    integer interval_minutes
    timestamptz next_check_at
    timestamptz down_since
    uuid created_by FK
    timestamptz created_at
  }
  uptime_result {
    uuid check_id PK, FK
    timestamptz checked_at PK
    boolean up
    integer status_code
    double duration_ms
    text error
  }
  share_link {
    uuid id PK
    uuid project_id FK
    text title
    jsonb content
    uuid created_by FK
    timestamptz created_at
    timestamptz expires_at
  }
  usage_limit {
    uuid organization_id PK, FK
    bigint limit_bytes
    integer_array percents
    timestamptz updated_at
  }
  usage_limit_destination {
    uuid organization_id PK, FK
    uuid destination_id PK, FK
  }
  usage_notice {
    uuid id PK
    uuid organization_id FK
    text month
    bigint limit_bytes
    integer percent
    jsonb notice
    timestamptz created_at
  }
  setting {
    uuid organization_id FK
    text key
    text value
    timestamptz updated_at
  }
  retention {
    boolean id PK
    integer detail_days
    integer number_days
    bigint max_bytes
    timestamptz updated_at
  }
  early_deletion {
    uuid id PK
    timestamptz before
    bigint bytes
    timestamptz created_at
  }
  job_run {
    text job PK
    timestamptz succeeded_at
    timestamptz late_at
    text error
  }
  telemetry_import {
    uuid id PK
    uuid_array projects
    boolean is_finished
    timestamptz imported_at
  }
  user ||--o{ session : has
  user ||--o{ account : has
  user |o--o{ invitation : creates
  user |o--o{ project : creates
  user ||--o{ organization_member : joins
  organization ||--o{ organization_member : has
  organization ||--o{ invitation : has
  organization ||--o{ project : owns
  organization |o--o{ setting : has
  organization ||--o| usage_limit : sets
  organization ||--|{ destination : has
  organization ||--o{ alert_rule : has
  usage_limit ||--o{ usage_notice : tells
  usage_limit ||--o{ usage_limit_destination : sends_to
  destination ||--o{ usage_limit_destination : used_by
  usage_notice |o--o{ delivery : sent_as
  project ||--o{ api_key : has
  project ||--|| sampling_policy : has
  project ||--o{ deployment : has
  project ||--o{ issue : has
  project |o--o{ alert_rule : watched_by
  project ||--o{ alert_incident : has
  project ||--o{ uptime_check : has
  project ||--o{ share_link : has
  deployment |o--o{ issue : suspected_in
  project ||--o{ error_fingerprint : has
  issue ||--o{ error_fingerprint : has
  issue ||--o{ issue_explanation : has
  project ||--o{ chat_question : has
  issue |o--o{ chat_question : asked_about
  alert_rule ||--o{ alert_incident : opens
  alert_rule ||--|{ alert_rule_destination : sends_to
  destination ||--o{ alert_rule_destination : used_by
  alert_incident |o--o{ alert_notice : is_told_by
  alert_rule ||--o{ alert_notice : sends
  project ||--o{ alert_notice : has
  alert_rule ||--o{ alert_issue : has_to_tell
  issue ||--o{ alert_issue : is_told_in
  alert_notice |o--o{ alert_issue : tells
  alert_notice |o--o{ delivery : sent_as
  destination ||--o{ delivery : gets
  user |o--o{ delivery : gets
  uptime_check ||--o{ uptime_result : has
  uptime_check |o--o{ alert_incident : is_down_in
```

Rules the diagram cannot show

- Every organization has at least one `organization_member` who is an `owner`. The check runs in a transaction that locks the organization.
- `invitation` is unique on `(organization_id, email)` and only has invitations nobody used yet. The link is calculated from `id` and the secret of the instance, so it is not in the database.
- `share_link.content` is a copy of the page at the moment it was shared, so the link outlives the telemetry. The link is calculated like the one of an invitation.
- Only one person has `user.is_operator`: the first account of the instance.
- `email_code` belongs to no user, because there is none until the code is right. An email has one code at most, and a new one replaces it.
- `deployment` has a row for every time a version went live. Two neighboring rows of a service and environment never have the same version, which is checked with the row of the project locked. So a report from CI fills in the row that Vittas detected by itself.
- `issue` is unique on `(project_id, fingerprint)`. One of kind `error` is found through `error_fingerprint`, which has its own fingerprint and every other one that leads to it. The other kinds have no row there.
- `alert_rule.project_id` is `NULL` for a rule that watches every project of the organization except sample data.
- `alert_rule.condition` is one value, because each metric needs other things and they are only read and replaced together. Its shape is `AlertConditionSchema` in `packages/contracts`.
- An alert rule has at most one open `alert_incident` in each project, or for each address (partial unique indexes where `ended_at IS NULL`).
- `alert_issue` has the new issues that a rule tells about. It is saved together with the issue and waits while `notice_id` is `NULL`, at most once for each rule and issue (a partial unique index).
- `alert_notice.incident_id` is `NULL` for a message about new issues.
- Every organization has exactly one `destination` of the kind `everyone`. It has no `name` or `target`, because the addresses are those of the members at that moment.
- A `delivery` is about either an `alert_notice` or a `usage_notice` (a check constraint). `user_id` is only set when the message goes to everyone, with one row for each person.
- The `notice` of `alert_notice` and `usage_notice` has the facts of the moment. Every retry sends the same message, even after the rule or the project was renamed.
- `usage_notice` is unique on `(organization_id, month, limit_bytes, percent)`, so each share of a limit is told once a month, and a changed limit starts over.
- `setting` is unique on `(organization_id, key)`, where two `NULL`s count as equal. `organization_id` is `NULL` for a setting of the whole instance, such as email, and set for a setting of one organization, such as its AI key. Every value is encrypted before it is saved.
- `retention` has at most one row, for the whole instance. Without it the defaults apply. It is not in `setting`, because those are lost when the secret changes. See [ADR 0039](../wiki/decisions/0039-the-worker-deletes-old-days.md).
- `early_deletion` has a row for each time that days went earlier than `retention` says, because the disk was nearly full. See [ADR 0062](../wiki/decisions/0062-old-days-make-room-on-a-full-disk.md).
- `job_run` has one row for each job of the worker. The worker writes when the job is late, so the web app, which shows it, needs no intervals.
- `telemetry_import` has one row for each [import](../wiki/export-and-import.md). The telemetry of its `projects` counts as old from `imported_at`. Until `is_finished`, the telemetry can be there without them.
- Deleting an organization deletes its settings and monthly limit. The API refuses it while the organization has projects, although the foreign key would delete them too. Deleting a project deletes everything under it. A background job deletes the telemetry in ClickHouse. Deleting a user sets `created_by` and `resolved_by` to `NULL`.

### AI assistants

What a person allows when they connect an AI assistant. The OAuth plugins of Better Auth decide the shape of all of these tables but `assistant_organization`, so they have columns that Vittas doesn't use. See [ADR 0029](../wiki/decisions/0029-ai-assistants-connect-with-oauth.md).

```mermaid
erDiagram
  jwks {
    uuid id PK
    text public_key
    text private_key
    text alg
    text crv
    timestamptz created_at
    timestamptz expires_at
  }
  oauth_client {
    uuid id PK
    text client_id UK
    text client_secret
    text client_discovery_id
    boolean disabled
    boolean skip_consent
    boolean enable_end_session
    text subject_type
    text_array scopes
    text_array client_credentials_scopes
    uuid user_id FK
    text name
    text uri
    text icon
    text_array contacts
    text tos
    text policy
    text software_id
    text software_version
    text software_statement
    text_array redirect_uris
    text_array post_logout_redirect_uris
    text backchannel_logout_uri
    boolean backchannel_logout_session_required
    text token_endpoint_auth_method
    text application_type
    text jwks
    text jwks_uri
    text_array grant_types
    text_array response_types
    boolean require_pkce
    boolean dpop_bound_access_tokens
    text reference_id
    jsonb metadata
    timestamptz created_at
    timestamptz updated_at
  }
  oauth_resource {
    uuid id PK
    text identifier UK
    text name
    integer access_token_ttl
    integer refresh_token_ttl
    text signing_algorithm
    text signing_key_id
    text_array allowed_scopes
    jsonb custom_claims
    boolean dpop_bound_access_tokens_required
    boolean disabled
    integer policy_version
    jsonb metadata
    timestamptz created_at
    timestamptz updated_at
  }
  oauth_client_resource {
    uuid id PK
    text client_id FK
    text resource_id FK
    jsonb metadata
    timestamptz created_at
  }
  oauth_consent {
    uuid id PK
    text client_id FK
    uuid user_id FK
    text reference_id
    text_array resources
    text_array requested_user_info_claims
    text_array scopes
    timestamptz created_at
    timestamptz updated_at
  }
  oauth_refresh_token {
    uuid id PK
    text token UK
    text client_id FK
    uuid session_id FK
    uuid user_id FK
    text reference_id
    text authorization_code_id
    text_array resources
    text_array requested_user_info_claims
    text_array scopes
    jsonb confirmation
    timestamptz auth_time
    timestamptz revoked
    timestamptz rotated_at
    text rotation_replay_response
    timestamptz rotation_replay_expires_at
    timestamptz expires_at
    timestamptz created_at
  }
  oauth_access_token {
    uuid id PK
    text token UK
    text client_id FK
    uuid session_id FK
    uuid user_id FK
    uuid refresh_id FK
    text reference_id
    text authorization_code_id
    text_array resources
    text_array requested_user_info_claims
    text_array scopes
    jsonb confirmation
    timestamptz revoked
    timestamptz expires_at
    timestamptz created_at
  }
  oauth_client_assertion {
    text id PK
    timestamptz expires_at
  }
  assistant_organization {
    uuid consent_id PK, FK
    uuid organization_id PK, FK
    uuid user_id FK
  }
  oauth_client ||--o{ oauth_consent : is_allowed_by
  oauth_consent ||--o{ assistant_organization : lets_read
  oauth_client ||--o{ oauth_refresh_token : holds
  oauth_client ||--o{ oauth_access_token : holds
  oauth_client ||--o{ oauth_client_resource : can_ask_for
  oauth_resource ||--o{ oauth_client_resource : is_asked_for
  oauth_refresh_token |o--o{ oauth_access_token : creates
```

- `oauth_consent` has one row for each user and assistant. The MCP server looks for it on every request, so deleting it ends the access at once.
- `assistant_organization` has the organizations that the user lets the assistant read. `organization_id` and `user_id` together point to `organization_member`, so leaving an organization deletes the row. See [ADR 0032](../wiki/decisions/0032-people-choose-what-an-assistant-reads.md).
- `user_id` in these tables points to `user`, and `session_id` to `session`. Deleting a user deletes everything their assistants had.
- An `oauth_client` without a consent is an assistant that introduced itself but that nobody has allowed, so it can read nothing. A background job deletes clients that had no token left for 30 days.
- `oauth_resource` has one row, the MCP address. After `PUBLIC_URL` changes it has one more, and assistants have to connect again.

## ClickHouse

ClickHouse has no foreign keys, so the lines are logical relations. The `ORDER BY` of every table starts with `project_id`. `requests`, `spans`, `exceptions`, `logs` and `metric_points` are partitioned by day, and `request_stats_1m` by week.

```mermaid
erDiagram
  spans {
    UUID project_id
    String trace_id
    String span_id
    String parent_span_id
    DateTime64 start_time
    Float64 duration_ms
    Float64 self_ms
    String service
    String service_version
    String environment
    String framework
    String name
    String kind
    String layer
    String native
    Bool failed
    String status_message
    Map attributes
    String route_id
    String method
    String route
  }
  requests {
    UUID project_id
    String trace_id
    String span_id
    DateTime64 start_time
    Float64 duration_ms
    Nullable stream_ms
    Bool is_root
    String service
    String service_version
    String environment
    String framework
    String route_id
    String method
    String route
    UInt16 status_code
    Bool failed
    Map layers
    Map service_layers
    String fingerprint
    Bool sampled
    String sample_reason
    Nullable request_bytes
    Nullable response_bytes
    String instance
  }
  exceptions {
    UUID project_id
    String fingerprint
    DateTime64 time
    String trace_id
    String span_id
    String service
    String service_version
    String environment
    String framework
    String route_id
    String method
    String route
    String layer
    String native
    String span_name
    String type
    String message
    Array stack
    String host
    String runtime
    Float64 uptime_ms
    Enum8 impact
  }
  error_groups {
    UUID project_id
    String fingerprint
    Tuple first
    Tuple latest
    Enum8 impact
  }
  request_stats_1m {
    UUID project_id
    DateTime minute
    String route_id
    String service
    String service_version
    String environment
    String framework
    String method
    String route
    Bool is_root
    UInt64 requests
    UInt64 failures
  }
  service_versions {
    UUID project_id
    String service
    String environment
    String service_version
    String framework
    DateTime64 first_seen
    DateTime64 last_seen
  }
  logs {
    UUID project_id
    DateTime64 time
    Enum8 level
    String service
    String service_version
    String environment
    String logger
    String trace_id
    String span_id
    String message
    Map attributes
  }
  metric_points {
    UUID project_id
    String metric
    String description
    String unit
    Enum8 kind
    Bool cumulative
    String service
    String service_version
    String environment
    String instance
    String scope
    Map attributes
    UInt64 series
    DateTime64 start_time
    DateTime64 time
    Float64 value
    UInt64 count
    Float64 sum
    Map buckets
  }
  usage_1d {
    UUID project_id
    Date day
    String kind
    String service
    String route_id
    String method
    String route
    UInt64 records
    UInt64 bytes
  }
  requests ||--o{ spans : trace_id
  requests ||--o{ exceptions : trace_id
  requests |o--o{ logs : trace_id
  exceptions }o--|| error_groups : rolls_up
  requests }o--|| request_stats_1m : rolls_up
  requests }o--|| service_versions : rolls_up
  requests }o--|| usage_1d : adds_to
  spans }o--|| usage_1d : adds_to
  exceptions }o--|| usage_1d : adds_to
```

| Table | One row is | Stored | Ordered by | Default retention |
| --- | --- | --- | --- | --- |
| `requests` | One entry span: a request or a job that one service received | For every request | `project_id, start_time` | 30 days |
| `spans` | One span | Only for traces chosen to be kept | `project_id, trace_id, start_time` | 30 days |
| `exceptions` | One error | Every time | `project_id, fingerprint, time` | 30 days |
| `logs` | One line that an app wrote to its log | Every time, also when its trace is not kept | `project_id, time` | 30 days |
| `metric_points` | One value that a process reported for a metric | Every time | `project_id, metric, series, time` | 90 days |
| `error_groups` | One group of errors, with the details of the first and the latest one and the worst that it did | Materialized view of `exceptions` | `project_id, fingerprint` | 90 days after the latest one |
| `request_stats_1m` | One minute of one route in one version | Materialized view of `requests` | `project_id, route_id, minute` | 90 days |
| `service_versions` | One version of a service | Materialized view of `requests` | `project_id, service, environment, service_version` | Never deleted |
| `usage_1d` | What one route of one service stored on one day, for each kind of data | Materialized views of `requests`, `spans`, `exceptions`, `logs` and `metric_points` | `project_id, day, kind, service, route_id, method, route` | Never deleted |

Above the size limit, the oldest days go earlier. See [How long data is kept](../wiki/retention.md).

`duration_ms` of a request is how long its caller waited. For a [stream](../wiki/adapters.md#answers-that-stay-open) that is until the answer began, and `stream_ms` is how long it stayed open after that, or `NULL` for every other answer. `duration_ms` of a span is its whole length.

`layers` is the time of everything under the request, including the services it calls. `service_layers` only counts work inside its own service. Time is in milliseconds everywhere, from the database to the screen.

A log written outside a request has an empty `trace_id`. `series` stands for whatever counts on its own: one process with one set of attributes since it started. `cumulative` says that `value` or `buckets` is a total since `start_time`, so a query takes off the point before. See [ADR 0031](../wiki/decisions/0031-keep-every-log-and-metric.md).
