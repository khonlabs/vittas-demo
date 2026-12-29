# 0052 Listen to Next.js instead of wrapping it

Status: accepted (2026-12-29)

## Context

Every other adapter gets the app when it is made, or the functions that the app gives to its framework. Next.js has neither. It finds pages, route handlers and server actions by their files, builds them into other files, and starts its own server. The app only gets one place that runs before everything else, `instrumentation.ts`.

A build also changes every file name and function name. The place of an error would be new with each deploy, so the same error would become a new issue each time.

## Decision

- **Steps come from the spans that Next.js makes.** Its spans are documented and go through the global OpenTelemetry. The SDK answers for the tracer called `next.js` and turns the spans that run code of the app into steps. When the app has its own OpenTelemetry, that one still gets every span.
- **Requests and everything below the handler come from `packages/sdk`**, as in every adapter. So the numbers of a request are measured in the same way for all frameworks.
- **What is not a promise of Next.js is in one file**, `next.ts`, and everything in it may be missing. Then a name or a step is missing, and nothing breaks.
- **The SDK reads the source maps**, in the process of the app and only when an error is sent. Vittas gets the place in the source.
- **What the SDK does for itself runs outside of the work that Next.js knows of.** Otherwise reading the clock for a step stops a page that is made in advance.

## Consequences

- One step for a page, with everything that its components call inside. There is no step for each component.
- A new version of Next.js can rename a span. The tests run the real framework, and steps are what fails there first.
- The first error in a file blocks the app for as long as reading its map takes, about 12 ms for each MB. Maps above 10 MB are not read, and 20 MB are kept.
- The app needs source maps next to its built files. Next.js 16 makes them by default, 15 with a setting, and the standalone output has to copy them.
- The Edge runtime is not measured.

## Alternatives not chosen

- **A plugin for the build that wraps each page and handler**, as Sentry does. It sees more, but there are two bundlers with different plugins, it makes builds slower, and it changes what the app exports.
- **A wrapper that people put around each handler.** It is easy to forget one, and pages have no place for it.
- **Sending source maps to Vittas.** The build would need an address and a key, and the server would have to keep the source of everyone's app.
- **`node --enable-source-maps`.** It makes every error slower, also those that the app expects, and does nothing on Bun.
