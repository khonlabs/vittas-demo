# 0049 Customers move their own data, in a file without people or secrets

Status: accepted (2026-12-28)

## Context

Until now only the person who installed Vittas could export, and only everything at once. In a cloud version [a customer wants to take only their own data](../../sources/2026-12-28-export-of-one-organization.md) before they leave, and to bring it back later. They manage an organization, not the installation, and everyone else on it must not notice.

That changes who writes the files. A file of a whole installation comes from the person who runs it, who can change anything anyway. A file of an organization can come from anyone who signed up, and they can write whatever they like into it.

## Decision

**There are two kinds of files**, told apart by `format`. The one of an installation stays as it is. The one of an organization has either all of its projects or one of them. An import page only takes its own kind, and says where the other one goes.

**An owner or admin exports, and imports into an organization that they manage already.** The import adds projects to it. It never creates an organization or an account, and changes nothing that is there.

**The file has no people and no secrets.** Members, invitations and who did what stay behind, because an admin must not take the accounts of others along, or add anyone to an organization without asking them. The key of the AI service stays behind too, since Vittas never shows it again after it was saved. Webhook addresses are in it, so the password stays required.

**Nothing in the file is trusted.** Rows go to the chosen organization, whatever they say. Telemetry of any project that the import doesn't add is dropped. Names, addresses and intervals follow the same rules as what people type.

**The age of telemetry counts from the import for each project**, and no longer for the whole installation. Otherwise one customer who comes back would keep the old data of everyone else on the disk.

## Consequences

- A new table in PostgreSQL doesn't compile until `tables.ts` says which of its rows belong to an organization.
- When only some projects of a day are too old, their rows are deleted from it, which makes ClickHouse write the rest of that day again. It only happens for as long as an import is younger than the retention.
- A project keeps its ID, so apps with their old API key go on sending. It also means that a project can only be in an installation once, and one that is still here is skipped, also when it is in another organization.
- Several customers can import at once. Each import has databases of its own, and at most 3 run at a time.
- An import can fill the disk that everyone shares. It stops when less than 2 GB are free, and the size limit of the installation counts for imported data as well.

## Alternatives not chosen

- **One kind of file with less in it.** The file of an installation has its secret, and its import may create accounts. One mistake in what is left out would give either to a customer.
- **Import as a new organization.** It would come back as it was, but people who have one already would have to move every project, and it says nothing about who its owner is.
- **People in the file**, who get their membership back when they have an account. An admin could then add anyone to an organization by writing an email address into a file.
- **A page where the person who runs the installation does this for a customer.** They would see data that they have no access to, and a customer would have to ask to leave.
- **New IDs for every project.** The same file could come in twice, but links in old messages would break, and so would telling whether it is here already.
