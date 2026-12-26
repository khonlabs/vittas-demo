# 0027 Members only look, admins manage

Status: accepted (2026-12-26). Replaces the roles of [ADR 0016](0016-organizations-own-projects.md) and who connects AI in [ADR 0018](0018-organizations-bring-their-own-ai-key.md).

## Context

An organization had owners and members, and a member could do almost everything an owner could. They could create projects and API keys, change sampling and delete alert rules. Someone who only wants to follow the numbers got all of that too. The project owner asked for [an admin role, and members who can only look](../../sources/2026-12-26-admin-role.md).

"Admin" was already the name of the person who installed Vitthas, so one word would have meant two things.

## Decision

| Role | Can do |
| --- | --- |
| `member` | See every project of the organization, and leave it |
| `admin` | Also create, change and delete projects, with their API keys, sampling, health checks, alert rules and issues. Connect AI and ask it about issues. Rename the organization. Invite, change and remove admins and members |
| `owner` | Also delete the organization, and give and take away the owner role |

- The roles are in order, and each can do everything the one below it can. `isAtLeast` and `rolesManagedBy` in `packages/contracts` are the only places that know the order.
- The `project` guard refuses every request from a member that is not a read. A new route is safe without anyone thinking about roles. `{ project: 'admin' }` also refuses reading, for API keys, sampling and health checks.
- Members see where an alert is sent, but only the host of a webhook. Whoever has the full address can post to the channel.
- Admins never see the invitation of an owner, because its link makes whoever opens it an owner. When an invitation changes from another role to owner it gets a new link, since an admin may have copied the old one.
- The person who installed Vitthas is the **operator** in code (`user.is_operator`) and "the person who installed Vitthas" on screens. That is a property of the account, not a role in an organization.
- New invitations are for a member unless the person inviting picks another role.

## Consequences

- Everyone who was a member before this can only look after the update, until an owner makes them an admin.
- A member who wants to ask AI about an issue asks an admin to press the button, because it costs the organization money. They can read the answer.
- An admin can remove other admins. Only owners are out of their reach.
- Pages hide what a member cannot do instead of showing it disabled, so every new button that changes something needs `useCanEdit`. Forgetting it shows a button that answers with an error, and nothing is changed.

## Alternatives

- **Permissions that owners tick for each person** fit every team, but small teams would have to understand a table of checkboxes, and every new feature would add a row.
- **Let members resolve issues** is handy for developers who fix them, but then "member" no longer means one thing that everyone understands. Those people can be admins.
- **Roles for each project** help when one team has a project it must not touch. Such a project can be in an organization of its own.
