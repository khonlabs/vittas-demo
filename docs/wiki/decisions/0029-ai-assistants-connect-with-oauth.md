# 0029 AI assistants connect with OAuth and only read

Status: accepted (2026-12-26). Since [ADR 0032](0032-people-choose-what-an-assistant-reads.md), an assistant only reads the organizations that its user chose.

## Context

People already ask Claude, ChatGPT and similar assistants why their backend broke, and paste what they find by hand. The project owner asked for a way to connect any of them to Vitthas as a plugin or connector, with a sign-in instead of a key.

All of them can connect to a remote server that speaks the Model Context Protocol (MCP). Its authorization standard is OAuth 2.1. Every installation of Vitthas has its own address, so an assistant can't know it in advance, and nobody can register Vitthas with each company.

## Decision

- **Vitthas is its own OAuth server.** The web app already has the accounts, so it signs people in and asks them to allow the assistant. The parts come from Better Auth and the MCP SDK. The standard has many details that are easy to get wrong, and both follow it.
- **Assistants introduce themselves.** Both ways of the standard work: a document on the website of the assistant, which also confirms its name, and registering without a key, which most still use. The page that asks for access says whether the name is confirmed and where the access goes.
- **An assistant reads as its user.** It sees the projects that the user can open, and that is checked on every request. A member who is removed from an organization is also gone from there for their assistants.
- **Every tool only reads.** Names and messages in traces come from outside, and a text in them could try to give the model orders. With tools that only read, such a text can't change anything in Vitthas.
- **There is one address,** `/mcp` under `PUBLIC_URL`, or on `localhost` without it. A token only works for the exact address it was made for. It has to be HTTPS, except on the same machine, as the standard demands. Otherwise the feature is off and the settings page says why.
- **Every assistant stays connected.** It gets a refresh token whether it asked for one or not, because many don't ask, and people would have to allow them again every hour.

## Consequences

- Claude, ChatGPT, Grok and Gemini connect from the servers of their companies, so they need a domain with HTTPS that is open to the internet. Assistants on the same machine, such as Claude Code, work right after the installation.
- Every member decides alone, and an owner can't forbid it. What an assistant reads goes to its company, including queries and error messages with personal values in them. Explanations by the AI of an organization leave those out, see [AI explanations](../explanations.md).
- Changing or resetting a password doesn't disconnect assistants. The settings page does.
- An assistant that runs inside a web page of another site can't connect, because the API doesn't allow other origins.
- Better Auth decides the shape of eight tables, with columns that nobody uses here.

## Alternatives not chosen

- **An API key for each person** is less code, but ChatGPT and Gemini have no place for one and Claude only offers it to some organizations. People would also paste a secret into another product.
- **A separate process for MCP** would need the same accounts, queries and permissions. It can still be split off, because `server/mcp` only uses the queries of the API.
- **Tools that change something,** such as resolving an issue, need a scope of their own and an answer to orders hidden in traces. They can be added without changing what is stored.
- **One tool that runs any query** is flexible, but a model then has to know the tables, and every query needs a check of what it may read.
