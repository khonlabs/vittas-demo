# 0035 The receiver is the registry for Go and Java too

Status: accepted (2026-12-27). Extends [ADR 0014](0014-serve-sdk-from-ingest.md) and [ADR 0020](0020-keep-every-sdk-file.md) to two more languages

## Context

The SDKs for npm come from the receiver itself, as a file behind a URL. Go and Java have no such thing: `go get` asks a module proxy or a git server, and Maven and Gradle ask a repository. The project owner chose between the receiver for both, the public registries for both, and one of each.

## Decision

- `ingest` answers `/sdk/go` the way a [Go module proxy](https://go.dev/ref/mod#goproxy-protocol) does, and `/sdk/maven` the way a Maven repository does. Both are plain files, so the receiver only serves a folder.
- `scripts/pack-sdk` makes these files with every build of `ingest`, next to the packages for npm. The one for Java needs Maven, so the image builds it in a stage of its own.
- All languages share `SDK_VERSION`. `packages/sdk/published` keeps the files of every published version, and packing fails when the content of one changes, as before.
- The module path of Go stays the one of the repository on GitHub, and the group of Maven is `io.github.khonlabs`. Both are what the public registries would ask for, so moving there later changes where an app looks and not what it writes.

## Consequences

- An app can be connected right after `docker compose up -d`, without internet access for the receiver, and always gets an SDK that fits its Vitthas.
- Go has to be told about the receiver with `GOPROXY`, and to skip the public checksum database for this one module with `GONOSUMDB`. The receiver comes first and is followed by `|`, so everything else still comes from the public proxy when the receiver does not have it or is not there.
- Maven refuses a repository without HTTPS, except on `localhost`. An app that is built in a container next to Vitthas needs a few lines in `settings.xml`. The Connect page shows them only then. Gradle needs one word.
- A CI that builds an app has to reach the receiver, as with npm.
- A developer of Vitthas without Java can still build everything else. The receiver then has no SDK for Java, and the build says so.
- Each version adds about 0.6 MB to the repository and the image.

## Alternatives not chosen

- **GitHub for Go and Maven Central for Java.** Nothing would have to be set up in the app. But a version on either can never be taken back, both need an account and a release of their own, and an installation without internet access could not install the SDK. The versions could also differ from what the receiver of the user knows. This stays possible later.
- **The receiver for Java and GitHub for Go.** A tag for each of the eight modules would be needed in this repository, and the two languages would follow different rules.
