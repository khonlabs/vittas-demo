# 0072 Ask AI about one issue or request at a time

Status: accepted (2027-01-02). It extends [ADR 0017](0017-verify-ai-against-evidence.md) and keeps its rule: the AI gets evidence, and code checks what it says.

## Context

An explanation answers one question about an issue: what is the likely cause. People then have the next one, such as what the code does before it fails or what happens when they retry. Someone who wants to understand a request that went well could not ask at all. They copied the page into another AI, which got more than it needed and was checked by nobody.

## Decision

- **A chat belongs to one issue or one request**, and opens next to it. There is no chat about a project
- **The AI gets a fixed set of evidence and no tools.** For a request that is how it ended, its steps and its last logs. For an issue it is the evidence of the issue, and the same about one request as an example. Code picks the steps: those that failed, then those with the most time of their own, up to 40
- **Each statement says what it rests on**, and the page shows it. `evidence` is measured and checked like a claim of an explanation. `knowledge` is true of programming in general, and may not invent a part of this app or ask for something unsafe. `unknown` is what the evidence can't tell
- **The first statement answers the question.** When it does not pass, the others make no sense without it, so the AI is asked once more and then there is no answer
- **An answer appears when it is checked, all at once.** It is never streamed
- **The chat is shared by the organization.** Admins ask, and members read. The next person finds the answer instead of paying for it again
- **The worker asks the AI**, as it does for explanations, so an answer arrives when nobody waits for it, and a restart loses none
- **Answers are in English**, also when the question is not. The rules against contradictions and unsafe advice read English, and would let any other language pass

## Alternatives

| Alternative | Why not |
| --- | --- |
| Tools that let the AI search requests and logs by itself | What it reads can hold text that somebody planted, and with tools such a text can reach everything else in the project. It also takes several calls for each question, which a small model of the team's own rarely gets right. [AI assistants](../assistants.md) do this over MCP, with the access of one person who is there |
| Show the answer while it is written | Statements would appear and vanish again when they fail the check, and people act on the first lines |
| Free text, checked as a whole | Nobody can see which sentence rests on what, and one wrong number would cost the whole answer |
| A chat for each person | The same question is paid for twice, and what one person learned is lost for the others |
| Send the whole trace | Attributes hold what users typed. A trace can have thousands of steps, and the ones that explain it are few |
| Only the evidence of an issue, without an example | It can't answer what the code does, which is what people ask first |

## Consequences

- A question that needs something else, such as how last week was, gets "Not in the evidence". The answer says where to look
- A true statement in words that the rules don't accept is lost now and then. That is the price of a check that needs no AI
- Advice has few numbers, because a number has to be in the evidence. "Wait a few seconds" passes and "wait 5 seconds" does not
- It has not been measured with a large model yet, like the explanations. The rules are measured on statements that we wrote by hand
- Questions about a request are deleted after as many days as requests are kept, because the page they belong to is gone by then
