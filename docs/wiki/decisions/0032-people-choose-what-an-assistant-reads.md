# 0032 People choose the organizations an assistant reads

Status: accepted (2026-12-26). Replaces the part of [ADR 0029](0029-ai-assistants-connect-with-oauth.md) that let an assistant read everything its user can open.

## Context

An assistant read every organization of its user, and nobody could change that. Someone who works for several teams may want ChatGPT to see two of them and not the third, whose data must not go to another company. The project owner asked to choose several organizations for one connection.

## Decision

- **The page that asks for access lists the organizations of the user,** and they tick one or more. All are ticked when the page opens, or the same ones as the last time.
- **The choice is saved for each connection** in `assistant_organization`, and the MCP server reads it on every request together with the consent. It can be changed at **Settings > AI assistants** without connecting again.
- **Only what was ticked can be read.** An organization that the user joins or creates later is not added by itself.
- **The choice belongs to the membership.** Whoever leaves an organization takes it away from their assistants. Joining again doesn't give it back.

## Consequences

- After creating or joining an organization, people have to add it to their assistants. The assistant knows this and tells them where, when a project is missing.
- Assistants that were connected before keep reading the organizations their user was in when Vitthas was updated.
- An owner still can't forbid members to connect an assistant, see ADR 0029.

## Alternatives not chosen

- **One organization for each connection** is what the OAuth plugin of Better Auth has a field for. People with several teams would have to connect the same assistant once for each of them.
- **Choosing projects** is more precise, but it is a long list, and a new project would be missing each time. The organization already is the line between people who may see data and people who may not.
- **"All organizations, also later ones" as another option** saves a visit to the settings. It would also send the data of a new customer to another company without anyone deciding so.
