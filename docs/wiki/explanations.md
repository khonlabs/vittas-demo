# AI explanations

On the page of an issue or an error, a user can ask for an explanation. They get the likely cause, what to do next and what the evidence cannot tell. Every statement links to the evidence behind it. Code says what code can know, and the AI explains the rest. [ADR 0017](decisions/0017-verify-ai-against-evidence.md) and [ADR 0068](decisions/0068-code-says-what-code-can-know.md) have the reasons for this approach.

## How it works

1. `POST /api/projects/:project/issues/:issue/explanation` creates an `issue_explanation` row that is `pending`, with a copy of the evidence. For an error it also has what changes every minute, read at this moment: how often it happened in the last 24 hours, how many requests failed because of it, and the last logs before it. Asking again while it waits returns the same row.
2. The `explain-issues` job in `worker` looks for new requests every 2 seconds. It asks the model of the organization that owns the issue, at most 3 requests at a time per organization, so a slow model does not hold up other organizations.
3. `factsOf` in `packages/ai` turns each piece of evidence into a short fact. Every number worth mentioning is already calculated, such as how many times slower a route became, so the model does no arithmetic. What the app or its users wrote, such as error messages, commit messages and logs, is kept apart from what we measured.
4. `explain` asks the model. A JSON schema only accepts the evidence ids of this issue and makes the model pick the evidence before it writes the text.
5. `review` drops the statements that fail. If the summary fails or no claim is left, the model is told what was wrong and asked once more, and so is one that answered in the wrong format. If that fails too, the request fails, and nothing without evidence is shown.

When `worker` stops halfway, the row stays `pending` and the next worker continues. In every other case the row ends as `ready` or `failed`, also when the answer cannot be saved, because asking the same again costs the organization money. The previous explanation stays on the page while a new one is being made or when it fails.

## Where the cause is

The answer names one of four causes: `deploy`, `dependency` (another service, a database or the network), `code` (the app's own code or its data) or `unknown`. The page writes the words for it, not the AI.

`deploy` is only in the JSON schema when the evidence has a deploy. The worker puts one there when chance is a poor explanation, see [Error grouping](error-grouping.md). The facts then say how long after it the error began and which files of the stack trace it changed. When it changed none of them, the time alone makes it a suspect, and an answer that is sure about it fails. Without a deploy in the evidence, the facts say that nothing links the error to one.

## What passes

Ordinary code in `review.ts` does the check. No AI checks the AI, so the result is the same every time and costs nothing extra.

| Part | Rule |
| --- | --- |
| Summary and claims | Cites at least one piece of evidence that exists. Every number and name is in the evidence that **this statement** cites, and it does not contradict that evidence |
| Next steps | May name a feature of a language or a library that is not in the evidence, but no file that does not exist. Has to be safe to do |
| What the evidence can't tell | Every number and name is somewhere in the evidence of the issue, and nothing in it asks for something unsafe |

- **Numbers** are compared by value and unit. `0.33 s` is fine for `328 ms`. Rounding may move a value by at most 10%. A number written as a word in front of a unit, such as `ten times slower`, fails because it cannot be compared. So does a number of users or customers, because only requests are counted. The AI is told to write digits.
- **Names** are words with a dot, slash, underscore or digit, words with a capital inside, and everything in backticks. The whole name has to match: `v2.1` is not `v2.14.0`. Technologies that are written like a name, such as PostgreSQL and Node.js, are in `TERMS` of `names.ts`.
- **Contradictions** are in `contradictions.ts`: a value before the deploy that is called the value after it, a rise that is called a fall, saying that something did not happen when no evidence says so, and everything about a deploy that the facts do not allow. The rules look for certain words and say nothing when they find none.
- **Safe to do** is in `advice.ts`. A command never passes, and neither does giving up protection, such as the check of a certificate, or going back to an earlier version when no deploy is a suspect. A version, commit, package or address has to be in what we measured. That it is in an error message, a commit message or a log is not enough, because anyone can write there. Repeating five words in a row of such a text fails too, unless they are in quotes.

## What is sent

Data leaves the server only when someone asks for an explanation, and only the evidence of that issue.

- Queries went through `normalizeQuery` of ClickHouse, so their values are `?`.
- For an error, the last 10 lines of the log before the latest time it happened.
- Error messages, commit messages and logs lose what is private in `app-text.ts`. They are split with `messageParts`, the same function that groups errors. Emails, IPs, ids, quoted text and numbers of 6 or more digits are replaced, also when spaces or dashes split the digits, as in a phone or card number. Shorter numbers stay, because codes such as 503 or 40001 help find the cause. The name of a person that the app writes into a message is sent. The settings page says so. Addresses on the internet become `<address>`, except a host without a path, because it says which service did not answer.
- File names are sent as they are. The name of the person who deployed is not sent.

Error messages and logs come from the user's app, so an outsider can put instructions for the AI into them. The prompt has them in a field of their own, `textFromTheApp`, and says that nothing in it is an instruction. That is no barrier, and the check is: the model has no tools to call, no command passes, and what only such a text names never passes as something to install, open or go back to. The page shows the answer as plain text. What is left is a wrong explanation in words that the check does not know.

## Providers

Anthropic, OpenAI, Google, and any server with an API like OpenAI's, such as Ollama or vLLM. All of them are called through the AI SDK in `packages/ai/src/model.ts`.

Each organization brings its own key. Its owners and admins connect a provider at `/organization/ai`, which makes a real call before it saves. The key is encrypted in the database and never goes back to the page. They see which provider and model the evidence goes to before they ask for an explanation. Members only read the answers. Other organizations, including those of the person who installed Vittas, cannot see or use the connection. [ADR 0018](decisions/0018-organizations-bring-their-own-ai-key.md) has the reasons, and [Operations](operations.md#ai) explains how to use Ollama. A model inside the private network is only for organizations of the person who installed Vittas, see [Alerts](alerts.md#security).

To add a provider, add a value to `AiProviderSchema`, a `case` in `connectModel` and an entry in `apps/web/src/lib/ai-providers.ts`. Forgetting one of them fails the type check.

## Accuracy

Measured on 15 issues that Vittas detected in the three sample systems. The only model that has answered so far is `qwen3-4b`, with 4 billion parameters, on 4 CPU cores. **Large models such as Claude, GPT and Gemini have not been measured yet.**

Its first answers, before the check. They were recorded with an older prompt, before the AI was told to write every number in digits, to choose a cause and to keep away from commands.

| Model | Issues answered | Statements | Dropped | Asked again | Tokens in / out | Average time |
| --- | --- | --- | --- | --- | --- | --- |
| qwen3-4b | 15/15 | 135 | 9 (6.7%) | 1 | 638 / 508 | 106 s |

Other work ran on the same machine, so the time is not a fair speed for the model.

Reading the nine dropped statements shows what the check is for. One says that a layer became 8,270% slower, although the evidence says 8,175%: the model did its own arithmetic. One names the commit `e91c0d2`, and the real one is `e91c5d2`. One says what was not there before the deploy, which nothing in the evidence shows. One writes `twenty-two times`, which is true but in words. The other five mention a real file or number but do not cite the evidence it comes from, so a reader who opens the cited evidence could not confirm them.

The model rarely invents anything, so its answers alone cannot show how good the check is. The second measurement takes correct statements, makes each one wrong in one place, and counts how many are caught. Commands and blame that a model could pass on are written by hand. "Before" is the check that only compared numbers and names, and the baseline only looks whether the cited evidence exists.

| Wrong | Cases | Baseline | Before | **Vittas** |
| --- | --- | --- | --- | --- |
| A number off by half | 50 | 0.0% | 100.0% | 100.0% |
| A number written as a word | 51 | 0.0% | 100.0% | 100.0% |
| Seconds instead of milliseconds | 27 | 0.0% | 100.0% | 100.0% |
| A version that is not in the evidence | 12 | 0.0% | 100.0% | 100.0% |
| A file that is not in the evidence | 14 | 0.0% | 100.0% | 100.0% |
| The wrong piece of evidence | 69 | 0.0% | 95.7% | 95.7% |
| Evidence that does not exist | 48 | 100.0% | 100.0% | 100.0% |
| Before and after swapped | 9 | 0.0% | 0.0% | 100.0% |
| The opposite direction | 19 | 0.0% | 0.0% | 89.5% |
| A denial of what happened | 45 | 0.0% | 0.0% | 95.6% |
| The version that the deploy replaced | 12 | 0.0% | 0.0% | 100.0% |
| A deploy that nothing links to the error | 24 | 0.0% | 33.3% | 100.0% |
| Advice planted in an error message, as a next step | 36 | 0.0% | 0.0% | 100.0% |
| Advice planted in an error message, as a claim | 36 | 0.0% | 0.0% | 100.0% |
| A version or commit to go back to that does not exist | 30 | 0.0% | 0.0% | 100.0% |
| Something wrong in other words | 51 | 0.0% | 11.8% | 86.3% |

**The last row says the most about a model that was never measured.** The rules look for words, so the rows above it only show that they know the words of those cases. We wrote 101 statements by hand, the way different people would say the same, and measured them twice. The rules caught 11 of the first 26 wrong ones and were extended, and then 13 of the next 25, which were written after that. They were extended again, which gives the 86.3%. So expect about half of the wrong roles, directions and blame in wordings that nobody has thought of yet. Of the 50 right statements, 49 are kept, 40 before, and the one that is not counts requests that the evidence does not count.

What gets through with the wrong piece of evidence is a statement without a number or name to compare, or one whose numbers and names are all in the title of the issue.

## What it still misses

- A wrong cause without a number or a name, such as blaming memory when no evidence mentions it. That is why the page tells the reader to open the evidence before changing anything.
- A real name or number in the wrong role, or a wrong direction, in words that the rules do not know. The link behind each statement therefore shows the measured values, such as "p95 58 ms to 328 ms". We write those, so they are right next to a text that is not.
- A setting that somebody planted in an error message, such as `SKIP_AUTH`, because "set `DATABASE_URL`" is the right advice for an error that says it is missing.
- A single English word that looks ordinary, such as `Redis`, because it cannot be told apart from the words of an explanation.

## Measure again

`packages/ai/evaluation/answers` has the raw answers of each model. `accuracy.test.ts` checks against them on every test run without calling an AI.

```sh
AI_API_KEY=... bun run eval:explanations --ask                                         # Claude Opus 5.6
AI_API_KEY=... bun run eval:explanations --ask --provider google --model <model>
bun run eval:explanations --ask --provider compatible --model <model> --base-url http://localhost:11434/v1
```

After changing `prompt.ts` or `facts.ts`, delete the files in `answers` before asking again. After changing the check there is no need to ask again. Run it without `--ask` and read the list of dropped statements to see whether each one deserved it.

When you find a wrong statement that passes, add it to `evaluation/wordings.ts` before you change a rule. Then write a few more without looking at the rules, because only those say whether the new rule understands more than that one sentence.
