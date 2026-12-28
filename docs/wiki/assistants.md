# AI assistants

People connect Claude, ChatGPT or another assistant to Vittas and ask why their backend broke. The assistant connects over the Model Context Protocol (MCP) and reads for its user, in the organizations that this user chose. The reasons are in [ADR 0029](decisions/0029-ai-assistants-connect-with-oauth.md) and [ADR 0032](decisions/0032-people-choose-what-an-assistant-reads.md).

This is not the AI that explains an issue inside Vittas. That one gets only evidence and has its own page, [AI explanations](explanations.md).

## Which assistants can connect

| Assistant | Needs | How we know |
| --- | --- | --- |
| Claude on the web, desktop and phone | A public HTTPS address | Its documentation. Our tests use the document in which Claude describes itself |
| Claude Code | Nothing, also works with `localhost` | The whole sign-in was tried with its own document, read from claude.ai |
| ChatGPT | A public HTTPS address | Its documentation |
| Grok | A public HTTPS address | Its documentation, which doesn't say how it registers. We support every way of the standard |
| Gemini | A public HTTPS address, a personal account in the US, English, 18 or older | Its documentation. People report on its forum that a sign-in sometimes doesn't finish |
| Codex, Cursor, VS Code and others | Nothing, also works with `localhost` | The standard. Our tests register with the kinds of callback addresses they use |

Nobody has connected the real ChatGPT, Grok or Gemini yet. It needs a public installation and an account at each of them. Update this table when someone does. The steps for users are in `apps/web/src/features/assistants/clients.ts`, and menus move, so each one also links to the guide of its company.

## How it works

The sequence is drawn in the [design documents](../design/sequences.md#an-ai-assistant-connects-and-reads).

| Part | Where |
| --- | --- |
| The address, and when there is none | `apps/web/src/server/mcp/address.ts` |
| OAuth: signing in, allowing, tokens | `mcp/oauth.ts`, on top of the OAuth plugins of Better Auth |
| `/mcp`: checks the token, that the user still allows the assistant, and which organizations | `mcp/endpoint.ts` |
| The tools | `mcp/tools.ts`. They call the same queries as the API, through `projectFor` |
| The time range a model asks for | `mcp/period.ts`. A quick range, or two ISO dates, because models write epoch times wrong |
| The environment | `list_projects` names those of each project, and the other tools take one. Without it they answer about all of them, and every issue, deploy and request says where it was |
| What a model reads | `mcp/answer.ts` and `mcp/outline.ts`. Dates it can read, short numbers, repeated queries as one step, and at most 150 steps of a trace |
| The page that asks, and the settings page | `apps/web/src/features/assistants` |
| Forgetting assistants that nobody used for 30 days | The `forget-unused-assistants` job |

A user has one connection for each assistant, however often they allow it. Of the routes of Better Auth, only those in `AUTH_ROUTES` of `modules/account.ts` are open, so a new way to connect may need another one there.

An access token lasts one hour and is renewed without the user. Disconnecting in **My account > AI assistants** works at once, because the endpoint looks for the consent on every request.

### Which organizations it reads

- The user ticks one or more of their organizations when they allow the assistant, and changes them later in **My account > AI assistants**. Both use `OrganizationChoice`, and a change also works at once
- `assistant_organization` has one row for each organization of a connection. It points to the membership, so leaving an organization deletes the row
- An organization that the user creates or joins later is not added by itself. The instructions of the server tell the model so, and it tells the user

## Add a tool

1. Add it to `registerTools` in `mcp/tools.ts`. Get the project with `open`, which refuses people outside of the organization and organizations that the user didn't choose, and call a query from `server/queries`.
2. Write the description for a model that has never seen Vittas: what it returns, when to use it, and which tool comes next. Throw a `ToolError` for what the model can fix by itself, such as an unknown project.
3. It must only read. A tool that changes something needs a new decision first, see ADR 0029. It also has to check the role of the user.
4. Never return a secret, such as the URL of a webhook. The answer goes to another company.
5. Call it in `mcp/mcp.integration.test.ts`, which connects with a real MCP client.

To try it with a real assistant, run `bun run dev` and `bun run seed`, then `claude mcp add --transport http vittas http://localhost:3000/mcp`.
