# Class diagram

## Main domain

```mermaid
classDiagram
  class User {
    +uuid id
    +string name
    +string email
    +boolean isOperator
  }
  class Organization {
    +uuid id
    +string name
  }
  class Membership {
    +OrganizationRole role
  }
  class Invitation {
    +string email
    +OrganizationRole role
    +Date expiresAt
    +token(secret) string
  }
  class Project {
    +uuid id
    +string slug
    +string[] formerSlugs
    +string name
    +SampleStatus sample
    +string[] healthCheckPaths
  }
  class ApiKey {
    +string prefix
    +string keyHash
    +Date revokedAt
    +verify(key) boolean
  }
  class SamplingPolicy {
    +boolean keepErrors
    +int slowMs
    +float baselinePercent
  }
  class Span {
    +string traceId
    +string spanId
    +string parentSpanId
    +Layer layer
    +string native
    +float durationMs
    +float selfMs
  }
  class RequestSummary {
    +string routeId
    +int statusCode
    +boolean failed
    +float durationMs
    +LayerTimes layers
    +boolean sampled
  }
  class ExceptionRecord {
    +string type
    +string message
    +StackFrame[] stack
    +string fingerprint
  }
  class Log {
    +LogLevel level
    +string message
    +string traceId
    +string spanId
  }
  class MetricPoint {
    +string metric
    +MetricKind kind
    +string unit
    +float value
    +string instance
    +Exemplar[] exemplars
  }
  class Exemplar {
    +float value
    +string traceId
    +string spanId
  }
  class Deployment {
    +string service
    +string version
    +string commitSha
    +Date deployedAt
  }
  class Issue {
    +IssueKind kind
    +string fingerprint
    +IssueStatus status
    +Evidence[] evidence
    +resolve() void
    +reopen() void
  }
  class Explanation {
    +ExplanationStatus status
    +string model
    +Evidence[] evidence
    +Cited summary
    +Cited[] claims
    +Cited[] nextSteps
    +string[] unknowns
  }
  class Question {
    +QuestionStatus status
    +string text
    +string traceId
    +Evidence[] evidence
    +Statement[] answer
  }
  class AlertRule {
    +AlertCondition condition
    +boolean enabled
    +Date watchingSince
  }
  class Destination {
    +DestinationKind kind
    +string name
    +string target
  }
  class AlertIncident {
    +Date startedAt
    +Date endedAt
    +float peakValue
  }
  class AlertNotice {
    +AlertEvent event
    +Date createdAt
  }
  class UptimeCheck {
    +string url
    +int intervalMinutes
    +Date downSince
  }
  class UptimeResult {
    +Date checkedAt
    +boolean up
    +int statusCode
    +float durationMs
  }
  User "1" --> "*" Membership
  Organization "1" *-- "1..*" Membership
  Organization "1" *-- "*" Invitation
  Organization "1" *-- "*" Project
  Project "1" *-- "*" ApiKey
  Project "1" *-- "1" SamplingPolicy
  Project "1" *-- "*" Deployment
  Project "1" *-- "*" Issue
  Organization "1" *-- "*" AlertRule
  Organization "1" *-- "1..*" Destination
  AlertRule "*" --> "0..1" Project : watches one or all
  AlertRule "*" --> "1..*" Destination : sends to
  Project "1" *-- "*" UptimeCheck
  Project "1" o-- "*" RequestSummary
  RequestSummary "1" o-- "*" Span
  RequestSummary "1" o-- "*" ExceptionRecord
  RequestSummary "0..1" o-- "*" Log
  Project "1" o-- "*" Log
  Project "1" o-- "*" MetricPoint
  MetricPoint "1" *-- "*" Exemplar
  RequestSummary "0..1" o-- "*" Exemplar
  Issue "*" --> "0..1" Deployment : suspect
  Issue "1" *-- "*" Explanation
  Issue "0..1" *-- "*" Question : asked about
  RequestSummary "0..1" o-- "*" Question : asked about
  AlertRule "1" *-- "*" AlertIncident
  Project "1" *-- "*" AlertIncident
  UptimeCheck "1" *-- "*" UptimeResult
  AlertIncident "*" --> "0..1" UptimeCheck : about
  AlertRule "1" *-- "*" AlertNotice
  AlertIncident "0..1" --> "*" AlertNotice : is told by
  AlertNotice "*" --> "*" Issue : tells
```

## Framework adapters

Every adapter turns the steps of its framework into the same set of `Layer` values. The web app only reads `Layer`, so a new framework needs no UI change. The diagram shows the SDK for JavaScript. The ones for [Go](../wiki/sdk-go.md), [Python](../wiki/sdk-python.md), [Java](../wiki/sdk-java.md), [PHP](../wiki/sdk-php.md) and [.NET](../wiki/sdk-dotnet.md) have the same parts in a core of their own.

```mermaid
classDiagram
  class Runtime {
    +string framework
    +Tracer tracer
    +offer() void
    +flush() Promise
  }
  class Step {
    +Context context
    +run(fn) T
    +exit(fn) T
    +end(error) void
  }
  class StepOptions {
    +string name
    +Layer layer
    +string native
    +number notableMs
  }
  class CleaningProcessor {
    +onStart(span) void
    +onEnding(span) void
  }
  class Batches {
    +add(item, textLength) void
    +post() void
  }
  class Outbox {
    +boolean isAway
    +post(serialize) void
    +flush() Promise
  }
  class ElysiaAdapter {
    +vittas(options) Elysia
  }
  class NestAdapter {
    +forRoot(options) DynamicModule
  }
  class HonoAdapter {
    +vittas(app, options) Hono
  }
  class ExpressAdapter {
    +vittas(app, options) Express
  }
  class FastifyAdapter {
    +vittas(app, options) FastifyInstance
  }
  class KoaAdapter {
    +vittas(app, options) Koa
  }
  class NextAdapter {
    +vittas(options) Instrumentation
  }
  ElysiaAdapter ..> Runtime : starts
  NestAdapter ..> Runtime : starts
  HonoAdapter ..> Runtime : starts
  ExpressAdapter ..> Runtime : starts
  FastifyAdapter ..> Runtime : starts
  KoaAdapter ..> Runtime : starts
  NextAdapter ..> Runtime : starts
  ElysiaAdapter ..> Step : creates
  NestAdapter ..> Step : creates
  HonoAdapter ..> Step : creates
  ExpressAdapter ..> Step : creates
  FastifyAdapter ..> Step : creates
  KoaAdapter ..> Step : creates
  NextAdapter ..> Step : creates
  Step ..> StepOptions
  Runtime *-- CleaningProcessor
  CleaningProcessor --> Batches : collects spans
  Batches --> Outbox : keeps until Vittas has them
```

## Ingest pipeline

```mermaid
classDiagram
  class OtlpReceiver {
    -RecentMap receivedPayloads
    +receive(body, contentType, key) ReceiveResult
  }
  class KeyResolver {
    +resolve(key) KeyOwner
    +policyOf(projectId) SamplingPolicy
  }
  class Pipeline {
    -RecentMap settledTraces
    +accepting() boolean
    +accept(projectId, spans) void
    +stop() Promise
  }
  class TraceBuffer {
    -Map traces
    +int bytes
    +add(projectId, spans) void
    +flush(now) void
    +drain() void
  }
  class CompletenessCheck {
    +missingFrom(spans, earlierParts) Missing
  }
  class TraceAssembler {
    +assemble(spans, earlierParts) AssembledTrace
  }
  class SamplingDecider {
    +decide(trace, policy, earlier) SamplingDecision
    +samplingPosition(traceId) float
  }
  class BatchWriter {
    -Line[] queue
    +int bytes
    +add(rows) void
    +flush() Promise
    +close(graceMs) Promise
  }
  OtlpReceiver --> KeyResolver : API key
  OtlpReceiver --> Pipeline : spans
  Pipeline *-- TraceBuffer
  Pipeline *-- BatchWriter
  Pipeline ..> KeyResolver : policy
  TraceBuffer ..> CompletenessCheck : how long to wait
  Pipeline ..> TraceAssembler : complete trace
  Pipeline ..> SamplingDecider : assembled trace
```

## Issue detectors, explanations and answers

```mermaid
classDiagram
  class Job {
    <<interface>>
    +string name
    +int everyMs
    +run(context) Promise
  }
  class Detector {
    <<interface>>
    +detect(context, window) Finding[]
  }
  class DeploymentDetection
  class ErrorGrouping
  class IssueDetection
  class AlertEvaluation
  class NewIssueNotification
  class NotificationDelivery
  class RegressionDetector
  class RepeatedQueryDetector
  class SlowDependencyDetector
  class IssueExplanation
  class QuestionAnswering
  class Explainer {
    +factsOf(subject) Facts
    +explain(model, issue) Explanation
    +answer(model, question) Answer
  }
  class Reviewer {
    +review(explanation, facts) Review
    +reviewAnswer(answer, facts, asked) Review
    +inventedIn(text, facts) string[]
  }
  class LanguageModel {
    <<interface>>
    +doGenerate(options) Promise
  }
  class Anthropic
  class OpenAI
  class Google
  class OpenAICompatible
  Job <|.. DeploymentDetection
  Job <|.. ErrorGrouping
  Job <|.. IssueDetection
  Job <|.. AlertEvaluation
  Job <|.. NewIssueNotification
  Job <|.. NotificationDelivery
  Job <|.. IssueExplanation
  Job <|.. QuestionAnswering
  IssueDetection --> Detector : runs
  Detector <|.. RegressionDetector
  Detector <|.. RepeatedQueryDetector
  Detector <|.. SlowDependencyDetector
  class DeployComparison {
    +compareDeploy(project, deploy, window) RouteImpact[]
  }
  class IssueStore {
    +saveIssues(issues) void
  }
  RegressionDetector --> DeployComparison : uses
  IssueDetection --> IssueStore : writes
  ErrorGrouping --> IssueStore : writes
  class Settings {
    +read(setting) value
    +of(organizationId) Settings
  }
  IssueExplanation --> Settings : key of the issue's organization
  QuestionAnswering --> Settings : key of the project's organization
  IssueExplanation --> Explainer : asks
  QuestionAnswering --> Explainer : asks
  Explainer --> LanguageModel : evidence only
  Explainer --> Reviewer : checks every answer
  LanguageModel <|.. Anthropic
  LanguageModel <|.. OpenAI
  LanguageModel <|.. Google
  LanguageModel <|.. OpenAICompatible
```
