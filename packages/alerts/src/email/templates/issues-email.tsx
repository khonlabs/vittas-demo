import type { AlertIssue, IssuesNotice } from '@vittas/contracts'
import {
  count,
  failsRequests,
  impactNote,
  int,
  ISSUE_KIND_LABELS,
  onEnvironment,
  startedAt,
} from '@vittas/core'
import { Section } from 'react-email'
import { exceptionOf, howOften, issuePath, ISSUES_SHOWN, suspectsOf, whenOf } from '../../issues-message'
import { cut } from '../../message'
import { type AlertEmailProps, AlertFrame, linksOf, type LinkTo } from './alert-frame'
import { DeployList } from './deploy-list'
import { Facts, Item, Part, Sentence, TextLink } from './layout'
import { MeasuredItem } from './measured-item'
import { Stack } from './stack'
import type { Tone } from './theme'

/** Says what is new, and with what Vittas measured about it, so people can often tell what broke without opening it */
export function IssuesEmail(props: AlertEmailProps<IssuesNotice>) {
  const { issues, total } = props.notice
  const [first] = issues
  return total === 1 && first ? <OneIssue {...props} issue={first} /> : <ManyIssues {...props} />
}

const toneOf = (issues: AlertIssue[]): Tone => (issues.some(failsRequests) ? 'critical' : 'warn')

const whereOf = ({ kind, route, service, environment }: AlertIssue) =>
  `${kind === 'error' && route ? `${route}, ` : ''}${service}${onEnvironment(environment)}`

function OneIssue({ issue, ...props }: AlertEmailProps<IssuesNotice> & { issue: AlertIssue }) {
  const { kind, title, route, service, environment, evidence, times, impact } = issue
  const exception = exceptionOf(issue)
  const note = impact && impactNote(impact)
  return (
    <AlertFrame
      {...props}
      badge={ISSUE_KIND_LABELS[kind]}
      tone={toneOf([issue])}
      title={cut(exception?.exceptionType ?? title)}
      at={startedAt(issue)}
      summary={
        <>
          {exception && <Sentence>{cut(exception.message)}</Sentence>}
          <Sentence>{whenOf(issue)}.</Sentence>
          {note && <Sentence>{note}</Sentence>}
        </>
      }
    >
      <Facts
        facts={[
          ...(route ? [{ label: 'Route', value: route }] : []),
          { label: 'Service', value: service },
          { label: 'Environment', value: environment },
          ...(times === null ? [] : [{ label: 'Happened', value: howOften(times) }]),
        ]}
      />
      {exception ? (
        exception.stack.length > 0 && (
          <Part title="Where it broke">
            <Stack frames={exception.stack} />
          </Part>
        )
      ) : (
        <Part title="What was measured">
          {evidence.map((item) => (
            <MeasuredItem key={item.id} item={item} />
          ))}
        </Part>
      )}
      <LikelyCause issues={[issue]} linkTo={linksOf(props.notice, props.publicUrl)} />
    </AlertFrame>
  )
}

function ManyIssues(props: AlertEmailProps<IssuesNotice>) {
  const { issues, total, rule } = props.notice
  const linkTo = linksOf(props.notice, props.publicUrl)
  const shown = issues.slice(0, ISSUES_SHOWN)
  const rest = total - shown.length
  return (
    <AlertFrame
      {...props}
      badge="New issues"
      tone={toneOf(issues)}
      title={count(total, 'new issue')}
      at={startedAt(issues[0]!)}
      summary={
        <Sentence>
          {rule.route ?? 'All routes'}
          {onEnvironment(rule.condition.environment)}.
        </Sentence>
      }
    >
      {shown.map((issue) => (
        <IssueItem key={issue.id} issue={issue} linkTo={linkTo} />
      ))}
      {rest > 0 && <Sentence>And {rest} more.</Sentence>}
      <LikelyCause issues={shown} linkTo={linkTo} />
    </AlertFrame>
  )
}

function IssueItem({ issue, linkTo }: { issue: AlertIssue; linkTo: LinkTo }) {
  const exception = exceptionOf(issue)
  return (
    <Section className="pt-7">
      <Item
        title={<TextLink url={linkTo(issuePath(issue))}>{cut(issue.title)}</TextLink>}
        note={`${whereOf(issue)}. ${whenOf(issue)}.`}
        value={issue.times === null ? undefined : `${int(issue.times)}×`}
      />
      {exception && <Stack frames={exception.stack.slice(0, 1)} />}
    </Section>
  )
}

const LikelyCause = ({ issues, linkTo }: { issues: AlertIssue[]; linkTo: LinkTo }) => (
  <DeployList title="Likely cause" deploys={suspectsOf(issues)} linkTo={linkTo} />
)
