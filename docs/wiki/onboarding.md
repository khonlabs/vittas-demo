# First run

The goal is to get from `docker compose up -d` to the first trace of your own app without reading any docs.

## The person who installs it

1. Open `http://localhost:4319` and get a single form: name, email, password and organization name
   Someone who used Vitthas before can [import an export](export-and-import.md) from here instead, and then signs in with their old account
2. Name a project, one field, or press **Try the sample data** to see first what you get
3. Pick one of the 14 frameworks, grouped by language, or OpenTelemetry for any other app. You get an `.env` file with the real API key and the address of this machine already in it, how to install the SDK, and the code to add
4. Call your app's API once. The page changes on its own when the trace arrives, with a button to open it. If it takes long, the page says what to check from what the system knows, such as a key that has never been used
5. The overview suggests next steps that are not done yet, such as inviting the team and setting up alerts, which starts from [templates](alerts.md#templates). They can be hidden

The steps stay at **Settings > Connect** of the project for the next app. A project whose keys were all revoked leads from there to **Settings > API keys** first, and a key that was just created is filled in when they come back.

## People who are invited

1. An owner or admin of the organization adds an email at **Organization settings > Members** and picks a role, and only then does the button to copy the link appear. They send the link in chat. Email doesn't have to be set up
2. The friend opens the link, picks a name and password, and lands on the organization's overview. An email that already has an account signs in and presses join
3. Someone invited as a member can only look. In a project without data they see that an owner or admin has to connect an app, not the steps to do it

Anyone can create another organization from the project menu, and invite people before it has a project. The reasons are in [ADR 0016](decisions/0016-organizations-own-projects.md).

## Sample data

- The button creates a project with `sample` set to `preparing`. The worker then sends a simulated system through the real `ingest` and finishes detecting issues before changing it to `ready`. This takes about 15 seconds
- No new data comes in. **Sample data** next to the name of the project says on every page that it is simulated, and opens the ways to create a fresh set, delete it, or connect a real app
- An organization can have one set. The button goes away once there is real data

## Rules that must not get worse

- Nobody has to edit a file or set a variable before the first start
- The code on the page works when copied. `tests/e2e/first-run.test.ts` reads it from the page and runs it with real Elysia, NestJS, Hono, Gin, Spring Boot, FastAPI, Django and Laravel apps and one with plain OpenTelemetry every time. The others share their steps with one of these. The same file tests invitations, public links, sample data and password resets
- Commands for JavaScript are for Bun, and Node.js is in a note. Java has Maven and Gradle to choose from, and Python has uv, pip and Poetry
- You can leave halfway and come back. A project without data shows the same steps again, but the API key has to be created again from that page, because only its hash is stored
- An app without an adapter still gets the framework name and the layers that OpenTelemetry reports (`packages/core/src/infer-layer.ts`)
