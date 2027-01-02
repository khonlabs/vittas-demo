# 0068 Code says what code can know, and the AI explains the rest

Status: accepted (2027-01-02), extends [ADR 0017](0017-verify-ai-against-evidence.md)

## Context

The check of [ADR 0017](0017-verify-ai-against-evidence.md) compared numbers and names. An answer that used the right ones to say something wrong passed: the values before and after a deploy swapped, "faster" for "slower", "is not" for "is", and above all "the deploy broke this, it is confirmed" about a deploy that changed a README. Next steps were looser still. An error message can hold text from anybody, and `curl ... | sh` from such a message passed as checked advice for a person with access to the server.

## Decision

- **Code decides what it can know.** The evidence says how long after the deploy the error began, which files of the stack trace the deploy changed, how many requests failed because of the error and that the numbers are about the last 24 hours. The AI gets these as facts and does not have to guess them
- **The cause is a field with four values**, `deploy`, `dependency`, `code` and `unknown`. `deploy` is only in the JSON schema when the worker found the deploy to be a suspect, so no answer can have it otherwise. The page writes the words for it
- **Text of the app is data of outsiders.** It is a field of its own in the prompt and in the facts. Nothing that is only there counts as known for advice, and a command never passes, wherever it comes from
- **Rules find contradictions.** They look for the words that give a number its role, a direction, a denial or blame, and compare them with the facts
- **The measured values stand next to each statement.** The link to the evidence shows them, and code writes it

Counts are read when somebody asks. The issue no longer stores how often an error happened, because the number was two hours old at best and nobody could see that.

## Alternatives

| Alternative | Why not |
| --- | --- |
| The AI writes references such as `{E2.before}`, and the page fills in the numbers | A swapped number would still be possible as a swapped reference, and "fell from {E2.before} to {E2.after}" is as wrong as before, so the rules for roles and directions stay. Google and some servers for self-hosted models ignore a `pattern` in a JSON schema, so a wrong reference could not be ruled out either. Small models would have to write a format that we can't measure today. Worth another look when answers of several models are recorded |
| No numbers in the text at all | The simplest check, but every recorded answer has numbers, so we can't say what a model would write instead |
| Let a second AI look for contradictions | For the reasons in ADR 0017. It could also follow the planted text |
| Show commands as "the AI suggests" | Somebody at night runs them anyway. Saying what to change is enough |
| Send no text of the app | The message is often the best hint about the cause |

## Consequences

- The rules know words, not meaning. Of 25 wrong statements in wordings that they were not made for they caught 13, see [Accuracy](../explanations.md#accuracy). The page still tells the reader to open the evidence
- A right statement in unlucky words is dropped. That happened to 1 of 50
- The update deletes the saved explanations, because they name no cause and were not checked this way. Asking again makes new ones
