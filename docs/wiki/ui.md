# Screens and writing

The pages grew out of the earlier demo and keep the patterns that passed its UX and accessibility review.

## Structure

- `apps/web/src/routes/_app`: every page that needs a sign-in. The project, time range and service are always in the URL, read with `useScope()`. The project tells which organization it is, read with `useOrganization()`. `organization` is only in the URL while an organization has no project
- `apps/web/src/routes/_focus`: pages that do one thing at a time without a menu: setup, signing in, accepting an invitation, creating an organization or a project
- `apps/web/src/features/<topic>`: the pages and parts of one topic. Shared parts are in `components`
- `apps/web/src/lib/queries.ts`: every TanStack Query query. Keys are `[kind, project slug or organization ID, ...]`
- React Compiler memoizes every component and hook, so don't write `useMemo`, `useCallback` or `memo`. It must not see the clock: show how long ago something happened with `<Ago>`, never with `Date.now()` in a component. See the [stack notes](stack-notes.md#react-compiler)
- Forms use `useAppForm` with the same schema as the API, and first complain on submit
- Tables use `useAppTable` and show themselves with `DataTable`, both in `components/data-table.tsx`. Columns are defined once, outside the component. `sortingInUrl` keeps the sorting in the URL. When the server has more rows than the page, set `manualSorting` and let the server sort, as in `TraceTable`. Lists whose rows are mostly text stay a `List`, and logs are always a `LogList`, on their own page and in a trace
- Charts are our own SVG and canvas in `components/charts`. They draw tens of thousands of dots without loading another library, so we don't use ECharts. `CountChart` is for things that are counted per period, `LineChart` for values over time. Both have zero on their axis, and a period without data is a gap in a `LineChart`, not a zero. `BarChart` draws stacked bars for days or months. Only the arithmetic of the block map on the usage page comes from a library, `d3-hierarchy`
- The timeline of a trace with more than 200 rows only renders the rows near the screen, with `useVisibleRows`. The selected row is always rendered, so the keyboard and screen readers never lose it. The search of the browser only finds rendered rows
- The timeline of a trace is as long as its last step, because a job from a queue can run long after the request. The share of a step is still a share of the request, or of the job it ran in
- The zoom of the timeline is two CSS variables on the tree, `--from` and `--span`, so zooming renders no row again

## Layout

The layout follows the dashboards of Railway and Vercel: one sidebar that stays, a thin bar on top, and the system drawn as a map.

- The sidebar holds everything that moves between pages: the project menu, search, the pages of the project and its services. A service there opens on the overview. The top bar only has breadcrumbs and the filters of the page
- A route's `staticData` tells the shell what it needs: `scope` for the filters, `crumb` for the name of a page below a menu item, and `wholeOrganization` for pages about every project, which leave the current project out of the menu and the breadcrumbs
- Breadcrumbs lead back up, so only `_focus` pages, which have no top bar, use `BackLink`
- `components/shell/range-picker.tsx` is the one place to choose the time, for every page with `scope`. See [Time range](#time-range)
- The overview goes from what is wrong to where: one sentence, the four numbers, the open issues, the charts and then the service map. Lines go from the caller to the service it calls, and the strip below a card names its data stores. `map-layout.ts` places the cards, so nobody arranges them by hand. Every caller has its own place to turn, so its lines never lie on top of those of another caller. Small screens show the same cards as a list
- Opening a service on the map shows a panel on the right and puts `open` in the URL, so the panel can be shared and the Back button closes it. The map stays usable next to it
- Below 1024 px, a floating bar at the bottom has the four `pinned` pages of `components/shell/nav.ts`. The rest is behind Menu

## Normal and Advanced

Everyone picks how much they want to see with the switch at the bottom of the menu. Both views show the same data, and pages open in Normal. The reasons are in [ADR 0034](decisions/0034-two-views-of-the-same-data.md).

| | Normal | Advanced |
| --- | --- | --- |
| For | Someone who runs a backend alone or in a small team | Someone who reads traces and percentiles every day |
| Menu | Leaves out Errors, Metrics and [Explore](#explore). An error is opened from its issue, and processor use and memory are on the performance page | Every page |
| Speed | "Typical" and "Slowest 5%" | p50, p95 and p99 |
| Where time goes | Four parts: Framework, Your code, Database, Other services | The nine layers |
| Requests | Bars for how many, a line for how long | A dot for each request, to select an area |
| A trace | Leaves out quick framework steps and says how many | Every step, zoom, a small picture of the whole request, attributes, and the view without an adapter |

- `useAdvanced()` from `lib/view.tsx` tells which one it is. Ask it in the smallest part that differs, not once for a whole page, so the two can't drift apart
- Most differences are in shared parts that need nothing from the page: `LayerBar`, `LayerTag` and `LayerLegend` use the parts of `slicesFor`, `useSpeedName` names a percentile, and `StatRow`, `TraceTable` and `RouteTable` pick their columns
- `partOf` in `components/shell/nav.ts` is for a page that only Advanced has in its menu. In Normal its address still works, and the menu marks the page that shows the most useful part of it
- Something that Normal leaves out must never be the reason that a request failed or was slow. When it leaves out a number of things, it says how many

## Explore

For questions that no other page answers, such as which version made one route slower. It shows one number of the requests over time, split by one of their properties, and a table with every number of each group.

- What can be compared is in `MeasureSchema`, and what it can be split by in `DimensionSchema`. Every dimension is also a filter with the same name, so a click on a row leaves only that group and splits it again
- The requests page takes the same filters from its URL, so "See requests" opens exactly the requests that a row counted. Both start at `selectRequests`, which decides what counts
- Split by service, route, version or framework, every call counts, also one from another service. Split by anything else, a request counts once, where it enters the system
- The chart draws the five highest, because more colors can't be told apart. The table has up to 100 groups and says how many are left out
- To add a dimension, add it to `DimensionSchema`. The types name the places that are missing, and `RequestFilterSchema` needs it too

## Time range

`range` in the URL and in the API is one value, so a link always opens the same view. `packages/core/src/time-range.ts` has everything there is to know about it.

| Value | Means | On the screen |
| --- | --- | --- |
| A quick range: `5m`, `15m`, `30m`, `1h`, `3h`, `6h` (default), `24h`, `7d`, `30d` | Ends now | Live. The page reads the data again every 10 seconds to 5 minutes, less often for longer ranges, and not while the tab is in the background |
| A fixed range: start and end in epoch ms, such as `1766700000000-1766786400000` | Always the same period, from a minute to a year | Paused. Nothing is read again |

- **Paused** turns the quick range into the fixed range that is on the screen, with the same bars. **Live** goes back to the shortest quick range that shows at least as much. A custom range is a fixed range, so there is no third state
- To add a quick range, add it to `QuickRangeSchema`, `LENGTHS` and `QUICK_RANGES`. The types name the places that are missing
- A new query for the pages takes its period from `windowOf`, uses both `from` and `to`, and adds `...keepUp(range)` in `lib/queries.ts`
- The overview only compares with the period before when there is data from its start. With requests kept for 30 days, the last 30 days have nothing complete to compare with
- A range can cover several days, so write a time with its date, with `dateTime`, `dateTimeSec` or `span`

## Look

Black, white and gray, with a hue only where it has a job. Dark is the default. Light and the system setting are in the account menu. The shades, the link color and the spacing follow what makes the text-heavy pages of PlanetScale easy to read, see [What we took from PlanetScale](#what-we-took-from-planetscale).

- Every color is a token in `apps/web/src/styles.css`, for both themes. Pages and charts only use the names, so a new look is a change in one file
- Every hue has one job. Blue (`--link`) is for links, the mark of the current place in a menu and the focus. Red always means that something is broken. Three [layers](#layers) and the [lines](#lines) of a chart with several have a color of their own. The blue of handlers only fills bars and swatches, and the blue of links is only in text and thin marks, so they don't get mixed up. Buttons and selected things stay gray. Success and warnings differ by icon and shade. To give them a hue again, change `--good-*` and `--warn-*`
- Text has three shades. `foreground` is for titles and values, `body` for sentences and is what text has by default, and `muted-foreground` for notes and labels. `font-medium` and `font-semibold` bring `foreground` with them, so weight and shade always go together
- Text needs a contrast of 4.5 on its own background, and the borders of fields need 3. The border of an outlined button (`--border-button`) is lighter, because its words already say that it is a button. A list with a button in every row stays quiet that way
- The page is never pure black. A card is one step lighter than the page, and a menu one step lighter than a card, so surfaces differ before their borders do
- Nothing has a shadow. Menus, tooltips and panels have a clearer border (`--input`) than cards, and dialogs dim the page behind them (`--overlay`)
- The components are the Lyra style of shadcn/ui (`base-lyra` in `components.json`), and everything is square: no round corners, no dots that are circles, and lines on the map turn at right angles. The theme has no radius and no shadow, so `rounded-lg` and `shadow-md` do nothing. Leave out `rounded-full` and `rounded-[...]`, which still work. Lyra keeps its switch round, ours is square
- Text is JetBrains Mono, the font of Lyra, with Anuphan for Thai. It is wide, so there are two sizes for text: 13 px (`text-sm`, the default) and 12 px (`text-xs`) for notes, tables and controls. Titles are `text-xl` and `text-base`. Fields have 16 px on small screens, because Safari on iPhones zooms in on anything smaller
- Links in text are blue and underlined, because color alone can't set them apart for everyone. A row that is a link as a whole keeps its title in `foreground`, so a list doesn't turn blue
- Content sits on cards (`--card`) with a thin border, a shade off the page. A list is one card with lines between its rows, made with `List`. Dots in the background (`dot-grid`) mean a map of services
- The main action of a page is the one solid button. The others are outlined
- Nothing makes people wait for an animation. A page, a chart, a number or a row is in its final place at once, so there is no animation library and no page transition. What is left is short and in CSS: colors when something is pointed at, and menus, dialogs and side panels that open. [Scenes](#scenes) only play where there is no data yet
- `Segmented` has two looks: `tabs` chooses what the list below shows, and `buttons` is for filters and settings
- The logo is a V made of a trace: the spans on its left step down, each one inside the last. `BrandMark` takes the color of the text around it. The icons of the browser tab are in `apps/web/src/assets`. `favicon.svg` follows the theme of the browser, and the two PNG files are pictures of its light version, so make them again when it changes. Keep horizontal edges on even numbers of the 32 by 32 grid, so they stay sharp at 16 px

The README shows three pages in `docs/images`. Take them again when these pages change: a new installation with the sample data, a window of 1280 by 800, at double scale. The trace is in the Advanced view and the others in Normal. Reduce them to 256 colors, which makes them three times smaller.

### Spacing

Few steps that are clearly different, so the space alone shows what belongs together. Before adding a border or a card, try one step more space.

| Between | Space |
| --- | --- |
| A label and its value, a title and its note | 4 to 6 px |
| Things of one group, such as buttons or the parts of a row | 8 to 12 px |
| A heading and its content, the edge of a card and what is in it | 16 px |
| Cards of one group, columns, the page header and the content | 24 to 32 px |
| Sections of a page | 48 px: `space-y-section`, `mt-section` or `gap-y-section` |

Sentences are at most 80 characters wide (`max-w-[80ch]`), because lines of a monospaced font get long quickly. `PageHeader` and `Section` in `components/page.tsx` have these spaces already.

### What we took from PlanetScale

Looked at in December 2026: their public website and what its designer [says about it](https://anthonyhobday.com/sideprojects/interviews/jason-long). We have not seen their dashboard behind the sign-in.

| They | We |
| --- | --- |
| One size of monospaced text. Headings differ by shade, weight and an underline | Two sizes and three shades of text |
| Black headings, dark gray text (`#414141`) and gray notes (`#737373`) on off-white | The same three steps in both themes |
| Blue is only for links, orange only for the main action and the bar next to the title | Blue for links and the current place. The main action stays the one solid button, because orange is too close to our red and amber |
| 24 px between paragraphs and 48 to 60 px between sections | The steps in [Spacing](#spacing) |
| Solid lines for what matters, dashed or pale ones for the rest | Fields have the clearest border, then buttons, then cards. Empty places are dashed |

### Layers

`apps/web/src/lib/layers.ts` gives each layer a fill and an icon. The work of the app itself has a hue: blue for handlers, amber for providers and teal for the database. The layers around it are gray, and stripes or dots tell those apart. The three hues were checked for color blindness in both themes, so check them again before you change one. Normal adds the layers together into four parts, and there other services are brown (`--line-5`), because stripes can't be told apart in the thin bars of a chart. The four were checked for color blindness too. Bars are never the only way to read a layer: names and times are next to them or in the tooltip. In the timeline, a step that enters a service shows the name of the service in place of its layer, a hollow bar waits for the steps inside it, a filled bar is a step's own work, and a red outline is where an error was thrown.

### Lines

A chart with one line draws it in the color of text. With several, up to 5, each gets one of `--line-1` to `--line-5`, by the order of the names and not of the values, so a line keeps its color when another one overtakes it. The five were checked for color blindness next to each other in both themes, and none is red. Their names are always in the key below the chart.

### Kinds of stored data

`apps/web/src/lib/usage-kinds.ts` gives spans, requests, jobs, logs, metrics and errors a color on the [usage](usage.md) page, from the `--u-*` tokens. Jobs are violet, because blue, amber and teal belong to layers, and errors are red like everywhere. They were checked for color blindness in the order of the stacked bars, which is the order of `UsageKindSchema`. The blocks of the map use tints of the same colors, light enough for text on top.

### Icons

`apps/web/src/icons` has every icon, drawn by us. Import them from `~/icons`. We don't use an icon package, because its icons can't say what a guard or a repeated query is, and their round ends don't fit the square look.

- `product.ts` has the things Vitthas shows and `interface.ts` the signs and actions. Each icon is named after what it means, not what it looks like, and one thing has the same icon on every page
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
| `reading` | While AI reads the evidence of an issue | Again and again |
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
| Loading for the first time | The loader waits for the main data. After 300 ms it shows `PageSkeleton` |
| Changing a filter | Keep showing the old data, faded with `Stale` |
| Empty | `EmptyState` says why it is empty and what to do next, with the icon of what is missing or a [scene](#scenes) |
| The whole page failed to load | `PageError` shows the `detail` from the API |
| One part failed to load | `SectionError`, and the rest keeps working. Use `throwOnError: false` |
| No trace yet | `_app.tsx` shows the connection steps, except on routes with `worksWithoutData` |

## Writing

The whole system is in English. There is no language switch.

- Plain words and short sentences. Start with the result the reader cares about, and leave out internal terms
- Sentence case for titles, buttons and labels. American spelling
- Titles, labels and buttons have no period. Full sentences in notes and messages do
- Buttons name what happens: "Delete project", never "OK"
- An error says what happened and what to do next. It is written once, in `apps/web/src/server/errors.ts`, and the page shows it as is
- No long dashes or arrows in place of words
- Numbers, counts and times go through `lib/format.ts`. Use `count(n, 'request')` for plurals. Times are in the time zone of the person looking. The browser keeps it in a cookie, so the server renders the same text. Alert messages reach many people, so they use the zone of the server and name it

The words for things are in the [glossary](overview.md#glossary). Use these for everything else, so the same thing always has the same name:

| Say | Not |
| --- | --- |
| Open, Resolved, Ignored | Active, Closed, Muted |
| Mark as resolved, Reopen, Ignore | Close, Restore |
| failed request, failure rate | error request, error rate |
| limit (of an alert rule, or for a month) | threshold, quota |
| firing, back to normal | triggered, recovered |
| template (of an alert rule) | preset, default rule |
| evidence | proof, facts |
| sign in, sign out | log in, log out |
| sample data | demo data, example data |
| log (one line), logs | log entry, record, event |
| processor use | CPU utilization |
| process (one running copy of a service) | instance, pod, replica |
| AI assistant (Claude, ChatGPT and others that connect to Vitthas) | client, agent, connector, app |
| Connect (the page that connects an app) | Connection, Integration |
| Typical, Slowest 5% (in Normal) | median, percentile |
