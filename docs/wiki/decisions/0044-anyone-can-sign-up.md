# 0044 Anyone can sign up, and an account comes before an organization

Status: accepted (2026-12-28). Replaces who can sign up in [ADR 0007](0007-first-run-owner.md)

## Context

The project owner asked for [signing up as it works everywhere else](../../sources/2026-12-28-sign-up.md), because Vittas also runs as a cloud version. Until now the first page made an account and an organization in one form, and after that nobody could get in without an invite link.

Two things were safe only because every account belonged to someone the owner knew. Nobody confirmed an email address, and any admin could point a webhook, an uptime check or an AI model at the network behind Vittas.

Other products answer the same questions like this. [Langfuse](https://langfuse.com/self-hosting/security/authentication-and-sso), which people also host themselves, lets anyone sign up until a variable turns it off. [Clerk](https://clerk.com/docs/guides/organizations/configure) by default makes people create or join an organization right after they sign up. [GitLab](https://docs.gitlab.com/security/webhooks/) by default keeps webhooks out of the local network.

## Decision

- **Anyone who can open the web app can create an account.** `ALLOW_SIGN_UP=false` closes this. Invite links and the first account still work then, so a closed installation can always be started and grow.
- **An account and an organization are two steps**, for the first person too. The first account only differs in one way: it becomes the operator.
- **Without an organization the app is open but locked.** The menu and the panels are there, so people see what they get, and only what an account can do by itself works. The form for an organization comes first and can be put off.
- **A new address is confirmed with a code before anything is saved**, when email is set up. Without email it can't be, and signing up works without a code. People who come with an invite link need no code, as before.
- **A forgotten password can be reset by email.** The answer is the same whether or not the address has an account.
- **Only organizations that the operator owns reach the private network.** This doesn't depend on `ALLOW_SIGN_UP`, because an invited person can also create an organization. The address is looked up once, checked, and used for the connection, so a name that changes its address in between doesn't help.

## Consequences

- After an update, an installation is open to new accounts until `ALLOW_SIGN_UP=false` is set. New people see no data of others, but they can use the disk. The release notes have to say so.
- An organization whose owner is not the operator can't use a webhook, an uptime check or a model inside the private network any more. The message says why. The operator can become an owner of that organization.
- A person who signs up while someone else's code is waiting for the same address replaces that code. Each address gets one email a minute at most.
- An address that is changed later in the profile is not confirmed.
- Nothing limits how much one organization stores. That was fine among people who know each other, and is the next thing a cloud version needs.

## Alternatives

- **Create an organization for everyone automatically**, named after the person. It saves a step, but people who wait for an invitation end up with an organization they never wanted, and teams with one called "Mali's organization".
- **Force people to create an organization before they see anything.** It is simpler, but the project owner asked not to have an empty page, and someone who only waits for an invite link would be stuck.
- **The email verification of Better Auth** saves the account first and confirms it later. Then accounts that nobody confirmed have to be cleaned up, and someone could take the address of another person until then.
- **Closed by default.** It is safer for people who update without reading, but the first thing a new visitor of a cloud version would see is a locked door, and the project owner asked for a switch to turn it off.
- **Block the private network for everyone.** People who host Vittas for themselves often have a chat server or Ollama on the same machine.
