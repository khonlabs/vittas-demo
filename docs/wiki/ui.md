# Screens and writing

Every page answers one question first and shows what the answer is made of below it. The reasons for the pages there are, and for public links, are in [ADR 0035](decisions/0035-fewer-pages-and-public-links.md).

## Structure

- `apps/web/src/routes/_app`: every page that needs a sign-in. The project, environment, time range and service are always in the URL, read with `useScope()`. The project tells which organization it is, read with `useOrganization()`. `organization` is only in the URL while an organization has no project. Someone without any organization only gets `/projects`, `/account` and `/server`, and parts that are also on those pages use `useOrganizationIfAny()`
- `apps/web/src/routes/_focus`: pages that do one thing at a time without a menu: signing up, importing an export, signing in, asking for a new password, accepting an invitation, creating an organization or a project. A short one is a `FocusPage`, which sits in the middle of the height, and on a phone at the top. A long one, such as the steps to connect an app or to import an export, starts at the top, so it stays still while its content changes
- `apps/web/src/routes/share.$token.tsx`: the only page that opens without signing in and shows data. See [Sharing](#sharing)
- `apps/web/src/features/<topic>`: the pages and parts of one topic. Shared parts are in `components`
- `apps/web/src/lib/queries.ts`: every TanStack Query query. Keys are `[kind, project slug or organization ID, ...]`
- `apps/web/src/lib/query-client.ts`: the rules for all of them, see [Fresh data](#fresh-data)
- React Compiler memoizes every component and hook, so don't write `useMemo`, `useCallback` or `memo`. It must not see the clock: show how long ago something happened with `<Ago>`, never with `Date.now()` in a component. See the [stack notes](stack-notes.md#react-compiler)
- Forms use `useAppForm` with the same schema as the API, and first complain on submit
- Requests, logs and issues arrive while people read them, so a page of these lists is a place between two rows and not a number of rows to skip. `pageOfList` in `server/queries/page.ts` reads it, and answers with the addresses of the pages `previous` and `next` to it, which go into the URL as `page`. Assistants go on with `next` too. An issue that happens again moves to the top of its list, so nobody reads it twice either
- Tables use `useAppTable` and show themselves with `DataTable`, both in `components/data-table.tsx`. Columns are defined once, outside the component. `sortingInUrl` keeps the sorting in the URL. When the server has more rows than the page, set `manualSorting` and let the server sort, as in `TraceTable`. A cell that holds a long name takes the room that is left and cuts it, so a table never pushes its numbers off a phone. Columns with `optional` give way on small screens, but never the one that the rows are sorted by. On a phone that one takes the place of a column with `givesWay`, so names stay readable. Lists whose rows are mostly text stay a `List`, and logs are always a `LogList`, on their own page and in a trace
- Charts are our own SVG and canvas in `components/charts`. They draw tens of thousands of dots without loading another library, so we don't use ECharts. `CountChart` is for things that are counted per period, `LineChart` for values over time. Both have zero on their axis, and a period without data is a gap in a `LineChart`, not a zero. `BarChart` draws stacked bars for days or months. Only the arithmetic of the block map on the usage pages comes from a library, `d3-hierarchy`
- The timeline of a trace with more than 200 rows only renders the rows near the screen, with `useVisibleRows`. The selected row is always rendered, so the keyboard and screen readers never lose it. The search of the browser only finds rendered rows
- The timeline of a trace is as long as its last step, because a job from a queue can run long after the request. The share of a step is still a share of the request, or of the job it ran in
- Names come from apps, so they can be a hundred letters without a space. `body` lets every text break, and a part of a flexible row needs `min-w-0` for it. No page is ever wider than the window
- Every machine has its own clock. When the one of a called service is so far apart that it would be drawn outside of the call to it, `startsOf` in `packages/core` puts it in the middle of that call
- A [stream](adapters.md#answers-that-stay-open) is "answered in 40 ms, then open for 4 min 55 s", in the words of `lib/request-time.ts`. Everywhere else its duration is the first of the two. A dashed line in its timeline shows where the answer began, and a step that ends after the line is no share of the request. Of a stream from plain OpenTelemetry only the second time is known, so the first is left out
- The zoom of the timeline is two CSS variables on the tree, `--from` and `--span`, so zooming renders no row again

## Layout

Two rows on top and one column below them. There is no sidebar, so the page has the whole width, and there are few enough pages for one row.

- The first row says where you are: the project menu, search, the view and the account. The second row has the pages, and the filters of the one that is open. It stays in place while the page scrolls
- Every page belongs to one [area](#areas), and the header and the menu only show that one
- The document is what scrolls, and `html` always keeps room for the scroll bar (`scrollbar-gutter`), so nothing moves sideways between a short page and a long one
- `components/shell/nav.ts` has the menu. A page belongs in it when people look for it by name. A page about one thing, such as a route or an error, marks its list in the menu with `also`, and its `BackLink` leads there
- A link with a slug that the project had before opens the page under the new one, see [Permissions](contracts.md#permissions)
- A link to a project that doesn't exist, or that someone can't see, says so. It never opens another project instead. That page has no menu, because the menu only leads to pages of the project. Any other missing page keeps it, except an address that starts like none of ours, such as `/nope`
- A route's `staticData` tells the shell what it needs: `scope` for the filters, `worksWithoutData` for pages of a project that open before its first trace, and `area` for pages that are not about one project
- `components/shell/range-picker.tsx` is the one place to choose the time, for every page with `scope`. See [Time range](#time-range)
- Below 1024 px, a bar at the bottom has the four `pinned` pages, and the rest is behind Menu. Rows stack their lines instead of getting narrower

### Areas

What a change reaches decides where its setting lives. An area never shows the settings of another one, so nobody changes something for a whole team while they think it is only for them. That matters most for people in several organizations.

| Area | Address | Has | How people get there |
| --- | --- | --- | --- |
| Project | `/`, `/settings` | Every page about the data of a project. Its settings are Connect, API keys, General and [Export](export-and-import.md), only for admins, and Usage | Settings in the menu |
| Organization | `/projects`, `/organization` | All projects. Its settings are General, Members, Notifications, Usage, AI and, only for admins, [Export and import](export-and-import.md) | The logo, or Organization settings in the project menu |
| You | `/account` | Profile, your own alert emails, and MCP, where AI assistants connect, the same in every organization | The account menu |
| Server | `/server` | Email, Storage, and [Export and import](export-and-import.md) of everything, only for the person who installed Vittas | The account menu |

- The route above the pages of an area says which one it is with `staticData: { area }`, and `useArea()` reads it. `lib/settings-sections.ts` lists the settings of each area
- The header names the place: the organization and project, only the organization, "My account" or "Server settings". The same menu leads back to a project from everywhere
- Switching organization on a page about an organization opens the same page of the other one
- API keys have a page of their own, and Connect leads there when the project has none. A new key stays in memory until people leave the settings of the project, so Connect can fill it into the steps
- An organization can only be deleted once it has no projects. Until then its settings list the projects that are left, to move or delete, instead of a button
- A project moves to another organization in its General settings. The person has to be an owner or admin of both, and the page only offers the organizations where they are. Sample data can't move, because each organization creates its own

## Pages

| Page | Answers | What is on it |
| --- | --- | --- |
| Overview | Is everything fine, and if not, what is wrong and where? | One sentence, four numbers, the first open issues and the service map |
| Issues | What do I have to fix? | Errors and performance problems in one list, grouped by the deploy that started them, with what the app handled by itself below the others |
| Requests | How many requests are there, how do they do, and which ones are they? | Four numbers that are also tabs, a chart of the chosen one, then routes and requests |
| Logs | What did my apps write? | A chart to pick a time, then every line |
| Metrics, only in Advanced | What do my apps measure about themselves? | A card for each with its number and its trend, by service |
| Deploys | Did this version make something worse? | What each deploy changed, and every route before and after |
| Uptime | Can people reach it? | Every address with its last 24 hours, and the form to add one |
| Alerts | Who hears about it, and when? | Rules on past data, and templates |

- The page of an issue and that of an error are the same story: the likely cause, where it broke, what led to it and examples. `features/issues/story.tsx` has its parts, and the facts are in a column at the side
- Red is for what makes requests fail, yellow for what still works, and gray for what nobody has to look at. The icon of an issue, its status and the bars that count it have the same color, from `lib/issue-kinds.ts`
- The headline of the overview, the cards of all projects, the project menu and `get_overview` of the MCP server give the same answer to how a project is doing right now: the `Situation` from `situationOf` in `packages/core`, in the words of `lib/situation.ts`. Never write another rule for when something is fine. See [ADR 0071](decisions/0071-one-answer-to-how-a-project-is-doing.md)
- The headline is about now, and the numbers below it about the period on the page, so each says which time it means. A period in the past has its own numbers as its headline
- A page may only say that nothing is wrong while Vittas looks. `useIsLate` tells when the job behind it is late
- The number of open issues is the same everywhere, and includes the errors that the app handled. They alone never make the overview say that something is wrong. See [What an error did](error-grouping.md#what-an-error-did)
- The number of firing alerts is the same in the menu and on the alerts page. Every address that is down is an alert of its own, although one rule watches all of them. The headline about one environment leaves out the rules that watch only another one
- The service map goes from the caller to the service it calls, and the strip below a card names its data stores. `map-layout.ts` places the cards, so nobody arranges them by hand. Every caller has its own place to turn, so its lines never lie on top of those of another caller. Small screens show the same cards as a list
- Rows of the lists open in a panel at the right, see [The panel](#the-panel)

## The panel

A click on a row shows everything about it in a panel at the right, next to the list. People compare requests by going from one to the next, and a page of its own made them lose their place each time, because a live list had moved on when they came back.

| Opens in the panel | Leads to its page |
| --- | --- |
| A request, on Requests and on the pages of a route, an error, a metric, and logs | A route and a metric. They are places with charts and lists of their own, not something to look at in passing |
| An error or another issue, on Issues | An issue on the overview, which has only a few |
| A deploy, on Deploys | Everything inside a panel. A panel never opens another one |
| A service, on the map of the overview | |

- **Open full page** at the top shows the same as a page. A click for a new tab on the row does so too, because the link of a row always has the address of the page
- The list stands still while the panel is open, also after a visit to the full page. `heldWhile(open)` in `lib/queries.ts` does that, and `PausedNote` says so. Everything that reads the same data has to be held too, such as the number next to Issues in the menu. What people change themselves, such as resolving an issue, still shows
- The way back from the full page goes to the list as it was, with its filters, its rows, its scroll position and the panel. `BackLink` knows from the state `fromPanel` that it can
- The panel is `open` in the URL, and the step of a request is `step`, so what someone sees can be shared. However many rows were opened, the Back button closes the panel. So does Escape, and the focus returns to the row
- The page next to it stays usable. The open row is lit through `aria-current`, and a row must never move when the panel opens or closes, or the next click lands on another one. So a list gets out of the way with `beside-panel`, which only works for rows that keep their height. Text that would wrap is cut to one line there
- A page and its panel show the same component, such as `RequestDetails`. It is laid out by its own width, with container queries (`@container`, `@4xl:`), not by that of the window. `useInPanel()` tells the few parts that differ: the title is smaller, and the way back and Share are left out
- What opens inside the panel stays inside it, such as the details of a step

To give another list a panel, extend the search of its route with `PanelSearchSchema`, wrap the page in `ListWithPanel`, spread `useRowLink()` on the link of each row, and add `heldWhile(open)` to the query.

## Asking AI

`AskAi` in `features/ai` is the button on the page of an issue, an error and a request, and the chat that it opens. What the AI gets and how its answers are checked is in [AI explanations and questions](explanations.md#questions).

- People read the page while they ask, so the chat never covers it when there is room. From 1280 px on it is docked at the right, and `page-column` in `styles.css` makes the page narrower by `--chat`. Anything else that should stay next to a page does the same with `data-beside-page`
- Below that it is a drawer over the page, and in [the panel](#the-panel) a drawer inside of it, so the list next to it can still be used
- A row of the page that opens in the panel covers the chat. It is back when the panel closes
- A link in an answer to a step selects it in the timeline and scrolls to it. A drawer closes for that, because the step is behind it
- What someone typed stays when the chat is closed
- It shows an answer from its question on, and not the end of it. While the AI reads, people can leave
- The picture for the wait is the scene `reading`, the same as for an explanation

## Requests

Every number, chart and list on the page is about the same requests. They all start at `selectRequests`, which decides what counts, and take the same filters from the URL.

- The four numbers choose what the chart shows: requests, failure rate, response time or data transfer. `MEASURES` in `lib/measures.ts` describes them
- Requests and background jobs are two sets of numbers that are never added up, because a job is slow by nature and would hide a slow request. A switch with both counts picks one for the whole page, as the filter `method=JOB`. Without it, a page shows requests, or jobs when a service or a project did nothing else in the period. Only the period decides that, never what a service did before. A card on the map and the panel of a service show both, what it did most first
- Picking a part of the chart lists the requests in it. A click on a route opens its page, which has the same four numbers
- The status filter goes from good to bad: All, OK, Failed. 4xx is last, because it is the mistake of the caller and few people need it
- A request without a status says `No answer`: the caller left before the app answered. It counts as a request, but not under OK, and its time is not compared between versions. The chart only tells failed from not failed, so it has no OK
- "Between services" has the routes that only other services call. The numbers above count a request once, where it enters the system, so these are not in them. Selecting a service counts every call to it, and then they are in the first list
- The list has the first 100 routes, by the column that sorts it, and says how many there are. Search reaches the others, and so do the places that pick one route: they ask the server for `route-names`, because no answer may have every route of an app in it
- Above 1,000 routes, the page says why and what to do. An app that sends no `http.route` has [one for each address](contracts.md#what-the-receiver-makes-of-otlp)
- Advanced can compare by route, service, version, status, method, environment or framework, for questions such as which version made one route slower. `DimensionSchema` has them, and each one is also a filter with the same name, so a click on a row leaves only that group. To add one, add it there. The types name the places that are missing, and `RequestFilterSchema` needs it too
- The chart of a comparison draws the five highest, because more colors can't be told apart. The table has up to 100 groups and says how many are left out

## Sharing

An issue, an error and a request have a Share button with three ways to show them to someone else.

| Way | For | What they get |
| --- | --- | --- |
| Copy link | People in the organization | The same page, after signing in |
| Copy as Markdown | An issue tracker, a chat or an AI assistant | The facts as text, from `lib/markdown.ts`. Times are in UTC, because nobody knows who will read it |
| Create a public link | Anyone, such as a contractor or the maker of a library | A copy of the page, for 30 days |

- A public link shows a copy that is made when the link is, so nothing that happens later can be seen through it. The copy leaves out attributes, names of people and machines, other requests, and everything else in the project. `server/queries/shares.ts` decides what goes in
- The dialog says what will be public before it is. Admins create and delete links, and all that work are listed in the settings of the project
- The shared page is the normal page inside `SharedView`. `TextLink` turns into plain text there, and `ActionLink` and `BackLink` disappear, so use those for every link on a page that can be shared
- Its head has the title and a description, which chats show next to the link
- To make another page shareable, add its content to `SharedContentSchema`. The types name the rest

## Normal and Advanced

Everyone picks how much they want to see with the switch in the top row, or in the menu on a phone. Both views show the same data, and pages open in Normal. The reasons are in [ADR 0034](decisions/0034-two-views-of-the-same-data.md).

| | Normal | Advanced |
| --- | --- | --- |
| For | Someone who runs a backend alone or in a small team | Someone who reads traces and percentiles every day |
| Menu | Leaves out Metrics. Processor use and memory are below the response times on Requests | Every page |
| Speed | "Typical" and "Slowest 5%" | p50, p95 and p99 |
| Where time goes | Four parts: Framework, Your code with jobs, Database, Other services | The nine layers |
| Requests | One chart for the chosen number | Also answers by status, a dot for each request, and comparing by a property |
| A trace | Leaves out quick framework steps and says how many | Every step, zoom, a small picture of the whole request, attributes, and the view without an adapter |

- `useAdvanced()` from `lib/view.tsx` tells which one it is. Ask it in the smallest part that differs, not once for a whole page, so the two can't drift apart
- Most differences are in shared parts that need nothing from the page: `LayerBar`, `LayerTag` and `LayerLegend` use the parts of `slicesFor`, `useSpeedName` names a percentile, and `TraceTable` and `RouteTable` pick their columns
- "Where the time goes" is about two requests that stand for many: a typical one, from those around p50, and a slow one, from those around p95. They add up to the numbers next to them. It is never an average, because one request that waits for five minutes adds more time to it than 30,000 normal ones, and it then names a layer that hardly any request spends time in. `timeByLayer` works it out for every page. Where there is room for only one of the two, such as in a list, it is the slow one. With fewer than 20 requests, there is only a typical one
- Percentiles are within 1% of the exact ones. Pages, alerts and MCP estimate them in the same way, so they show the same number for the same requests
- An address works in both views. When someone in Normal opens a page that only Advanced has in its menu, the menu shows it for as long as it is open
- Something that Normal leaves out must never be the reason that a request failed or was slow. When it leaves out a number of things, it says how many

## Environments

People look at one environment at a time, because the numbers of two of them together describe neither. The reasons are in [ADR 0048](decisions/0048-environments-never-mix.md).

- The select in the header is next to the one for the service. It counts for every page with `scope.environment` in its `staticData`, for the number next to Issues and for the search. It is only there when a project has several environments
- Pages open with the environment that users are on. `mainEnvironment` in `packages/core/src/environment.ts` picks it by its name: `production`, `prod` or `live`, then the one without a name, then the one that sent data first. When that would leave out a service that doesn't say where it runs, they open with all of them
- `environment` in the URL is a name or `all`. `environmentFor` in `routes/_app.tsx` puts it there, also when a link has one that the project doesn't know
- A project has the environments that sent a request in the last 30 days. One that only has deploys is not among them, or people could land on empty pages
- The page of an issue, an error, a request or a deploy is about one environment, whatever the select says. It names it, and its links to other pages carry it along
- `OnEnvironment` puts " on staging" behind the name of a service or a deploy, and `RowOnEnvironment` does so in a list. Both say nothing when it would be the same everywhere. Lines on Logs name theirs while the page shows all environments
- To compare environments, use Compare by on Requests or Split by on a metric. Compare by turns the select to all of them

## Time range

`range` in the URL and in the API is one value, so a link always opens the same view. `packages/core/src/time-range.ts` has everything there is to know about it.

| Value | Means | On the screen |
| --- | --- | --- |
| A quick range: `5m`, `15m`, `30m`, `1h`, `3h`, `6h` (default), `24h`, `7d`, `30d` | Ends now | Live. The page reads the data again every 10 seconds to 5 minutes, less often for longer ranges, and not while the tab is in the background. **Not live** says that reading failed, so some numbers are from before |
| A fixed range: start and end in epoch ms, such as `1766700000000-1766786400000` | Always the same period, from a minute to a year | Paused. The charts and lists of requests stay as they are. Issues, deploys, alerts and uptime are always about now |

- The last bars of a chart don't have all of their numbers yet, because the last one is still running and the receiver keeps a trace open for up to 8 seconds. `windowOf` says with `completeUntil` what has arrived. Charts draw the bars that end after it lighter and call them "not complete". Small charts next to a number leave them out, because they would look like a fall
- **Paused** turns the quick range into the fixed range that is on the screen, with the same bars. **Live** goes back to the shortest quick range that shows at least as much. A custom range is a fixed range, so there is nothing else to choose
- To add a quick range, add it to `QuickRangeSchema`, `LENGTHS` and `QUICK_RANGES`. The types name the places that are missing
- A new query for the pages takes its period from `windowOf`, uses both `from` and `to`, and adds `...keepUp(range)` in `lib/queries.ts`
- The overview says "Up from" or "Down from" when a number changed by more than chance and more than 5%, else "About the same". `changesOf` in `packages/core` decides, with the same kind of interval as [detection](detection.md). Two periods of a healthy app with 1,000 requests look different in under 1% of cases
- One problem can have two numbers, because the headline is about now and the issue about when it began. Each says so
- The overview only compares with the period before when there is data from its start. With requests kept for 30 days, the last 30 days have nothing complete to compare with
- A range can cover several days, so write a time with its date, with `dateTime`, `dateTimeSec` or `span`

## Fresh data

Vittas is open all day on someone's second screen, so a page has to be right without a reload. `createQueryClient` has the rules, and a page needs no code for them.

- After every change the page reads all of its data again, and so does every other page when it opens. One change can show in places that its author doesn't think of, such as a destination in the settings of an alert. Never call `invalidateQueries` for a change. `meta: { refresh: false }` is for a change that no page shows, or after which the whole page loads again
- A refused change also reads everything again, because the usual reason is that someone else was faster
- What the worker finds, such as issues and deploys, is read every minute, as often as the worker looks. Alerts and uptime are read twice a minute
- While Vittas itself doesn't work, `StatusBanner` says so on every page. `queries.status()` has every job that is late and since when, and whether the disk is full. A page that says that all is well asks `useIsLate` first, and one that has no data shows `NoDataHint`, so that nobody looks for the fault in their app
- A tab that comes back reads what is older than a minute
- When reading again fails, the data that is there stays. `Loaded` and `query.data` come first, and an error only shows when there is nothing else. `StatusBanner` then says on every page that new data fails to load and when the oldest data on it is from, so "No alerts firing" never looks like news. The Live button says it too
- Whatever failed is read again every 15 seconds, also data that is otherwise read once. Write an interval as `readEvery`, which takes care of that
- A page that could not open at all does the same. `PageError` asks for what is missing and opens the page once the server has answered
- An answer that something doesn't exist is final, so nobody waits for more tries. A list that a tab has can still be older than a link, so `findInProjects` reads the projects once more before a service is called missing
- When the session ends, the page loads again and leads to signing in. A change that was refused because of it is the exception: the page stays with what was typed, and the error says to sign in in another tab

## Look

The app around the data is black, white and gray, and the data has color. The page, the menus and the buttons stay quiet. The charts, the services and the projects don't, so Vittas is pleasant to look at when everything is fine, and what broke still stands out. Dark is the default. Light and the system setting are in the account menu. The shades, the link color and the spacing follow what makes the text-heavy pages of PlanetScale easy to read, see [What we took from other products](#what-we-took-from-other-products).

- Every color is a token in `apps/web/src/styles.css`, for both themes. Pages and charts only use the names, so a new look is a change in one file
- A hue is for data, a status, a link (`--link`) or the focus, and each has one job, see [Color](#color). Buttons, tabs and the mark of the open page stay black, white and gray
- Text has three shades. `foreground` is for titles and values, `body` for sentences and is what text has by default, and `muted-foreground` for notes and labels. `font-medium` and `font-semibold` bring `foreground` with them, so weight and shade always go together
- Text needs a contrast of 4.5 on its own background, and the borders of fields need 3. The border of an outlined button (`--border-button`) is lighter, because its words already say that it is a button. A list with a button in every row stays quiet that way
- The page is never pure black. A panel is one step lighter than the page, and a menu one step lighter than a panel, so surfaces differ before their borders do
- Nothing has a shadow. Menus, tooltips and panels have a clearer border (`--input`) than panels, and dialogs dim the page behind them (`--overlay`)
- The components are the Lyra style of shadcn/ui (`base-lyra` in `components.json`), and everything is square: no round corners, no dots that are circles, and lines on the map turn at right angles. The theme has no radius and no shadow, so `rounded-lg` and `shadow-md` do nothing. Leave out `rounded-full` and `rounded-[...]`, which still work. Lyra keeps its switch round, ours is square
- Text is JetBrains Mono, the font of Lyra, with Anuphan for Thai. It is wide, so there are two sizes for text: 13 px (`text-sm`, the default) and 12 px (`text-xs`) for notes, tables and controls. The title of a page is `text-2xl` and that of a section `text-base`. Fields have 16 px on small screens, because Safari on iPhones zooms in on anything smaller
- Links in text are blue and underlined, because color alone can't set them apart for everyone. A row that is a link as a whole keeps its title in `foreground`, so a list doesn't turn blue
- Content sits right on the page, between thin lines. The title of a `Section` runs on as a line to the edge, rows of a `List` have a line between them, and numbers next to each other share theirs. Only one thing that stands on its own gets a `Panel`, such as the details of a step or an explanation. Things that people compare by their picture and not by a column, such as projects and metrics, are each a `Card` in a `CardGrid`. Dots in the background (`dot-grid`) mean a map of services
- The line that matters is the one that is lit. The place an error was thrown, the selected step and the open page in a menu have a background and a 2 px bar at one edge. The bar is red only where something broke. Never light two rows of one list
- The main action of a page is the one solid button. The others are outlined, and a page that only shows things has none
- Nothing makes people wait for an animation. A page, a chart, a number or a row is in its final place at once, so there is no animation library and no page transition. What is left is short and in CSS: colors when something is pointed at, and menus, dialogs and side panels that open. [Scenes](#scenes) only play where there is no data yet
- `Segmented` has two looks: `tabs` chooses what the list below shows, and `buttons` is for filters and settings
- The logo is a V made of a trace: the spans on its left step down, each one inside the last. `BrandMark` takes the color of the text around it. The icons of the browser tab are in `apps/web/src/assets`. `favicon.svg` follows the theme of the browser, and the two PNG files are pictures of its light version, so make them again when it changes. Keep horizontal edges on even numbers of the 32 by 32 grid, so they stay sharp at 16 px

The README shows three pages in `docs/images`. Take them again when these pages change: a new installation with the sample data, a window of 1280 by 800, at double scale. The trace is in the Advanced view and the others in Normal. Reduce them to 256 colors, which makes them three times smaller.

### Spacing

Few steps that are clearly different, so the space alone shows what belongs together. Before adding a border or a panel, try one step more space.

| Between | Space |
| --- | --- |
| A label and its value, a title and its note | 4 to 6 px |
| Things of one group, such as buttons or the parts of a row | 8 to 12 px |
| A heading and its content, the edge of a panel and what is in it | 16 px |
| Columns, parts of one section | 24 to 32 px |
| The page header and the content | 40 px |
| Sections of a page | 56 px, and 32 px in a panel: `space-y-section`, `mt-section` or `gap-y-section` |

Sentences are at most 80 characters wide (`max-w-[80ch]`), because lines of a monospaced font get long quickly. `PageHeader` and `Section` in `components/page.tsx` have these spaces already.

### What we took from other products

Principles only. No layout, text or picture of ours comes from them.

#### PlanetScale

Looked at in December 2026: their public website and what its designer [says about it](https://anthonyhobday.com/sideprojects/interviews/jason-long). We have not seen their dashboard behind the sign-in.

| They | We |
| --- | --- |
| One size of monospaced text. Headings differ by shade, weight and an underline | Two sizes and three shades of text |
| Black headings, dark gray text (`#414141`) and gray notes (`#737373`) on off-white | The same three steps in both themes |
| Blue is only for links, orange only for the main action and the bar next to the title | Blue for links. The main action stays the one solid button in black or white, because orange is too close to our red and yellow |
| 24 px between paragraphs and 48 to 60 px between sections | The steps in [Spacing](#spacing) |
| Solid lines for what matters, dashed or pale ones for the rest | Fields have the clearest border, then buttons, then panels. Empty places are dashed |

#### Better Auth

Looked at in December 2026: the public website, also in black and white.

| They | We |
| --- | --- |
| Thin lines and the cells of a grid in place of cards with a gap between them | `Section`, `List` and `Stats` share their lines, and `Panel` and `CardGrid` are the exceptions |
| The product explains itself with what it makes, not with illustrations | Signing in shows a trace next to the form, as the app draws it |
| Everything a developer needs next can be copied: a command, a prompt, Markdown | [Sharing](#sharing) |
| Short text, and titles that state the result | The title of a page is a sentence with a number in it when something is wrong |

#### evlog

Looked at in December 2026: the public website of a logger, also square and in a monospaced font.

| They | We |
| --- | --- |
| In a block of output, one line is lit and has a bar at its edge | The line that matters is lit, see [Look](#look) |
| One request keeps its name and number wherever it appears | An issue has the same title, number and icon in every list, on its page, in the copied text and behind a public link |
| On a phone, columns become lines below each other | Issues, deploys and steps stack, and their title gets the whole width |

We left out their cut corners, metal gradients and text that fades in, because they decorate and make people wait.

### Color

| Color | Job | Where |
| --- | --- | --- |
| Red, `--critical*` | Something fails | Errors, a rise in failures, 5xx |
| Yellow, `--warn*` | It works, but is worth a look | Slower routes, a response time that went up, repeated queries, warnings, 4xx |
| Green, `--good-*` | Healthy, or better than before | A service without issues, an address that is up, a faster route, a failure rate that went down, Live |
| Blue, `--ok` | An amount with nothing wrong in it | Requests, 2xx, logs that are neither errors nor warnings, a metric, the number an alert watches |
| Cyan, `--time*` | How long requests take | Every response time over time and in bars. Typical is gray, and the slowest 1% goes further from the background |
| Pink, `--transfer*` | How much data was sent and received | Data transfer |
| Five, `--line-*` | Things with a name but no order. The first is the same blue | [Lines](#lines) of a chart, the mark of a project |

- [Layers](#layers) and [kinds of stored data](#kinds-of-stored-data) have colors of their own, always with a key next to them
- What is measured has the same color in its number, chart, trend and bars. `MEASURES` in `lib/measures.ts` and `lib/speeds.ts` have them
- `broken` in `lib/issue-kinds.ts` decides if a kind of issue is red or yellow, and its icon, badge and service on the map all follow it
- The mark of a project gets its color from its name, so it is the same for everyone and in every list
- A color never says something alone. A status has an icon or words, a chart has a key, and red and green differ in shape too, because some people can't tell them apart
- Check a new color for color blindness against every color it can be next to, in both themes. The fill of a chart needs a contrast of 3 on the page

### Layers

`apps/web/src/lib/layers.ts` gives each layer a fill and an icon. The work of the app itself has a hue: violet for handlers, amber for providers and teal for the database. The layers around it are gray, and stripes or dots tell those apart. The three hues were checked for color blindness in both themes, so check them again before you change one. Normal adds the layers together into four parts, and there other services are brown (`--line-5`), because stripes can't be told apart in the thin bars of a chart. The four were checked for color blindness too. Bars are never the only way to read a layer: names and times are next to them or in the tooltip. In the timeline, a step that enters a service shows the name of the service in place of its layer, a hollow bar waits for the steps inside it, a filled bar is a step's own work, and a red outline is where an error was thrown.

### Lines

A metric with one line draws it in `--line-1`, the blue of every amount. With several, up to 5, each gets one of `--line-1` to `--line-5`, by the order of the names and not of the values, so a line keeps its color when another one overtakes it. The five were checked for color blindness next to each other in both themes, and none is red. Their names are always in the key below the chart.

### Kinds of stored data

`apps/web/src/lib/usage-kinds.ts` gives spans, requests, jobs, logs, metrics and errors a color on the [usage](usage.md) pages, from the `--u-*` tokens. Requests are the blue they have on every page, jobs are pink, because violet is too close to that blue in the light theme, and errors are red like everywhere. They were checked for color blindness in the order of the stacked bars, which is the order of `UsageKindSchema`. The blocks of the map use tints of the same colors, light enough for text on top.

### Icons

`apps/web/src/icons` has every icon, drawn by us. Import them from `~/icons`. We don't use an icon package, because its icons can't say what a guard or a repeated query is, and their round ends don't fit the square look.

- `product.ts` has the things Vittas shows and `interface.ts` the signs and actions. Each icon is named after what it means, not what it looks like, and one thing has the same icon on every page
- A new icon is one `draw({ line, solid, tone })` on a grid of 16 by 16. `solid` has the main shapes, `line` strokes of 1.5 px and `tone` paler shapes behind them, which fill up when the link or button around them is pointed at or selected. Use edges on whole numbers, straight lines and square ends, and look at it at 16 px in both themes
- An icon has the color of the text around it, is 16 px unless a class says otherwise and is hidden from screen readers. A button with only an icon needs an `aria-label`
- An icon helps to find a thing again, so put it next to the name of the thing: in menus, on facts (`Fact`), on issues (`KindIcon`) and on layers (`LayerIcon`).
- The CLI of shadcn/ui writes imports from `lucide-react` into new components. Replace them with ours

### Scenes

Six small Lottie animations in `apps/web/src/animations/scenes.ts` make the moments without data less empty.

| Scene | Where | Plays |
| --- | --- | --- |
| `waiting` | Until the first trace of a project arrives | Again and again |
| `building` | While the sample data is created | Again and again |
| `reading` | While AI reads the evidence of an issue or a request | Again and again |
| `ok` | The first trace has arrived, or nothing is open | Once |
| `lost` | Page not found | Once |
| `unplugged` | The page failed to load | Once |

- A scene only repeats while something is really going on. All others play once and stay on their last frame, so nothing moves next to text that someone reads. Pages with data have no scene
- `<Scene>` shows one, and `EmptyState` takes one or an icon as its `picture`. The text next to a scene says everything, because screen readers skip it and people who prefer less motion see one still frame
- Scenes are written with `box`, `line` and `area` from `lottie.ts`, not exported from an animation tool. They are made of squares and take their colors from classes such as `fill-foreground`, so they follow the theme
- The player loads when the first scene is shown, and other pages never load it. See the [stack notes](stack-notes.md#lottie)

## States every part needs

| State | What to do |
| --- | --- |
| Loading for the first time | The loader waits for the main data. After 300 ms it shows `PageSkeleton`, which says in words after another second that it still loads |
| Changing a filter | Keep showing the old data, faded with `Stale` |
| Empty | `EmptyState` says why it is empty and what to do next, with the icon of what is missing or a [scene](#scenes) |
| The whole page failed to load | `PageError` shows the `detail` from the API |
| One part failed to load | `SectionError`, and the rest keeps working. Use `throwOnError: false` |
| It doesn't exist | `NotFound` for a page, and `Loaded` says so in a panel |
| No trace yet | `_app.tsx` shows the connection steps, except on routes with `worksWithoutData`. They stay when the first trace arrives, until people go on from it |
| No requests in the period | "No data", never 0 ms or 0%, which would look healthy |
| Opened with a public link | No menu, no actions and no links to the rest, with `useIsShared` |

## Writing

The whole system is in English. There is no language switch.

- Plain words and short sentences. Start with the result the reader cares about, and leave out internal terms
- Sentence case for titles, buttons and labels. American spelling
- Titles, labels and buttons have no period. Full sentences in notes and messages do
- Buttons name what happens: "Delete project", never "OK"
- An error says what happened and what to do next. It is written once, in `apps/web/src/server/errors.ts`, and the page shows it as is
- No long dashes or arrows in place of words
- A deploy is called by its service and version. Put `OnEnvironment` behind it, which adds the [environment](#environments) when the project has several
- Numbers, counts and times go through `lib/format.ts`. Use `count(n, 'request')` for plurals. Times are in the time zone of the person looking. The browser keeps it in a cookie, so the server renders the same text. When that cookie is missing or names another zone, the page loads once more before anything shows (`lib/time-zone.ts`). Alert messages reach many people, so they use the zone of the server and name it

The words for things are in the [glossary](overview.md#glossary). Use these for everything else, so the same thing always has the same name:

| Say | Not |
| --- | --- |
| Open, Resolved, Ignored | Active, Closed, Muted |
| Resolve, Reopen, Ignore | Mark as resolved, Close, Restore |
| failed request, failure rate | error request, error rate |
| limit (of an alert rule, or for a month) | threshold, quota |
| up, down (of an address) | online, offline, healthy |
| address (that Vittas checks) | URL, endpoint, monitor |
| firing, back to normal | triggered, recovered |
| back to normal by itself (of an issue that nobody resolved) | recovered, auto-resolved |
| template (of an alert rule) | preset, default rule |
| destination (where messages go), everyone (each member by email) | channel, target, contact point, recipient |
| evidence | proof, facts |
| sign in, sign out | log in, log out |
| sign up, create an account | register, join (which is for an invite) |
| sample data | demo data, example data |
| log (one line), logs | log entry, record, event |
| processor use | CPU utilization |
| process (one running copy of a service) | instance, pod, replica |
| Ask AI, AI answers (the chat about one issue or request) | Chat with AI, Copilot, assistant |
| AI assistant (Claude, ChatGPT and others that connect to Vittas) | client, agent, connector, app |
| Connect (the page that connects an app) | Connection, Integration |
| MCP (the page where people connect an AI assistant) | AI assistants, Connectors |
| My account, Organization settings, Server settings | Preferences, Workspace, Instance settings |
| public link | share link, shareable URL, guest access |
| slug (the name of a project in links) | short name, ID, handle, key |
| Export, import (of everything, an organization or a project) | backup and restore, migrate, dump |
| Response time (of many requests) | latency |
| Typical, Slowest 5% (in Normal) | median, percentile |
