# 0037 Alerts belong to the organization, and people only choose their own inbox

Status: accepted (2026-12-27). Extends [ADR 0015](0015-deliver-alerts-at-least-once.md) to more than one receiver for each message

## Context

The project owner asked for [alerts of the whole team](../../sources/2026-12-27-team-alerts.md), because the ones we had felt personal. Every member could see a rule, but each rule was for one project and had one address that someone typed in. A team with five projects needed the same rule five times. Hearing about it by email meant one person's address, or a shared inbox from outside of Vitthas. A new webhook had to be changed in every rule, and someone who joined later heard nothing.

Other tools split this in the same places. In [Grafana](https://grafana.com/docs/grafana/latest/alerting/fundamentals/notifications/) a rule points to a contact point that others share. In [Sentry](https://docs.sentry.io/product/notifications/notification-settings/) a team sets up the alert, and each person can turn its emails off for themselves.

## Decision

- **A rule belongs to an organization.** It watches all projects or only one. For all projects it also watches the ones created later. Each project has its own values, incidents and messages, so a busy project never hides a broken small one. Sample data is left out, because it breaks on purpose.
- **Where a message goes is a destination of the organization**, and a rule or the monthly limit picks one or more. A destination is a webhook with a name, an email address, or everyone. Changing it once changes every rule.
- **Everyone** is there from the start and can't be deleted. The addresses are those of the members at the moment something breaks, so people who join or leave need no change to any rule.
- **What counts for the team is set by admins, and what reaches one inbox by its owner.** A person can turn off the emails that go to everyone, for each organization. Nobody else gets less because of it, and admins see how many people the emails reach.
- **Each receiver has its own row in `delivery`**, one for each webhook, address and person. It has its own ID, retries and result. One full mailbox or one broken webhook holds nobody else up and sends nothing twice to the others. Alerts and messages about the monthly limit share this queue.
- A project that moves to another organization takes its own rules along. They send to everyone there until someone picks other destinations, because the old ones belong to the old team.

## Consequences

- Turning off, changing or deleting a rule for all projects counts in each of them. The page says so before and after.
- A rule for all projects can't be about one route, because routes belong to a project.
- A message to everyone is one email for each person, so an organization of 20 sends 20 emails through the email service.
- Members see the name of a destination, but neither its address nor the page that manages it.
- Deleting a destination that is the only one of a rule is refused, because the rule would go on watching and tell nobody.
- Existing addresses became destinations in the migration, one for each different address of an organization.

## Alternatives

- **Rules for one project and rules for the organization, on two pages.** Two lists answer the same question, and people would have to know which one a rule is in.
- **Personal rules next to team rules.** A person who wants to hear about less can turn emails off. Rules of their own would need permissions, a second list and an answer to what happens when they leave. This stays possible later.
- **Groups of people, on-call schedules and escalation** fit larger teams. A small one can use a webhook of a tool that does this.
- **One email with every member as a receiver** is a single message, but shows the addresses to everyone, and one refused address can stop it for all.
