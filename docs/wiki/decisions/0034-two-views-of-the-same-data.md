# 0034 Two views of the same data

Status: accepted (2026-12-27)

## Context

Pages showed everything at once: nine layers, percentiles, a dot for every request, a table of attributes. Someone who runs a small backend alone has to learn these words before the page says anything to them. Someone who does this for a living needs exactly that detail. The project owner asked for both, with the simple one first and without storing less.

## Decision

- **Each person switches between Normal and Advanced** in the menu or the search. It starts in Normal.
- **The view only decides what is shown.** Both read the same API and nothing is stored differently, so a number is the same in both. An address works in both too, so a link never depends on who opens it.
- **The view is a cookie, not a setting of the account.** The server reads it and renders the right page at once. It holds for one browser.
- **The order of a page is the same in both.** Advanced adds to it or shows a richer chart in the same place, so switching never means searching.
- **Normal has fewer names, not only fewer things.** The nine layers become four parts: Framework, Your code, Database and Other services. Percentiles become "Typical" and "Slowest 5%".
- **Normal hides detail that explains nothing, and says so.** A trace leaves out the quick steps of the framework, tells how many, and has a button to show them. A step that was slow or failed always stays.

## Consequences

- A new page has to work in both views. `useAdvanced()` tells them apart, and the shared parts in [Screens and writing](../ui.md#normal-and-advanced) already do.
- The list of routes is now part of the performance page. Its old address redirects, because alerts that were sent before link to it.
- Someone who uses two browsers chooses twice.

## Alternatives not chosen

- **A simple app and a separate dashboard for professionals** would be two sets of pages to build and to keep the same.
- **A view for the whole organization** would make people in one team argue about it. How much someone wants to see depends on the person.
- **A switch on each part of a page** gives the most control and the most to learn.
- **The account instead of a cookie** follows a person to other browsers, but needs a column, an endpoint and a request before the first page can render. It can still be added, as the cookie can become its copy.
