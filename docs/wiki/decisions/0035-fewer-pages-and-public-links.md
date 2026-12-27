# 0035 Fewer pages, and links that anyone can open

Status: accepted (2026-12-27)

## Context

Every new kind of data had brought a page of its own. Requests were on Requests, Traffic, Performance and Explore, and what was wrong was on Errors and Issues. The menu had 12 items, and people had to know which page answers which question. The project owner asked for a product that is frictionless, easy to use, beautiful, easy to share, cleaner and simpler, and allowed every page and menu to be replaced.

Nothing could leave the app either. Showing an error to someone meant a picture of the screen or an account for them.

## Decision

- **A page is a question, not a kind of data.** Traffic answers everything about requests and replaces four pages. Issues has everything that is wrong, and errors are one kind of it. Connecting an app and usage are in Settings, because people go there to set something up.
- **One set of filters for a whole page.** The numbers, the chart and the lists on Traffic always show the same requests, so nobody has to compare two pages to trust one.
- **The menu is one row on top.** With seven pages in Normal, a sidebar costs more width than it gives.
- **Old addresses don't redirect.** The product is not released to anyone who depends on them yet. Alerts and usage messages link to the new ones.
- **A public link opens a copy.** It is made when the link is, holds one issue, error or request, and works for 30 days. It doesn't read live data, so a link can never show more than what its maker saw.
- **The copy leaves out what a stranger must not see:** attributes, names of people and machines, other requests and everything else in the project. Messages, queries and stack traces stay, because without them the page says nothing. The dialog says so before the link exists.
- **The link is an ID with a signature.** The database holds the copy and no secret, and a link that was guessed or edited fails before anything is read. Invitations already work this way.
- **Admins create and delete public links,** the same people who can change the rest of a project. Members can copy the page as Markdown, because they could copy the text anyway.

## Consequences

- A new kind of data first has to find its place on one of the pages. A new page needs a question that none of them answers.
- A copy keeps the shape it had. A change to `SharedContentSchema` has to keep reading copies that are up to 30 days old, or delete them.
- Deleting the telemetry of a project also has to delete its copies. They are rows that belong to the project in PostgreSQL, so that happens on its own.
- Personal data that an app writes in its messages can become public when an admin shares it. We say so and can't detect it.

## Alternatives not chosen

- **Keep the pages and group them in the menu.** The question which page to open stays.
- **Public links to live data** would need every query to know what a stranger may see. One mistake in one of them would leak data.
- **A secret stored for each link** needs a hash and can't be shown again. A signature lets an admin copy the link later.
- **Whole projects or dashboards in public** are a different feature with a much larger risk, and nobody asked for it.
