------------------------------- MODULE Steps -------------------------------
(***************************************************************************)
(* The steps of one request, as in src/Core/Step.cs and src/Core/Entry.cs. *)
(*                                                                         *)
(* Every action is what one method does while it holds the lock of the     *)
(* request. An app can work on a request with many threads, so they can    *)
(* come in any order. ModelTests compares this with the real classes.      *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    N,           \* How many steps there can be. The first one is the request.
    MaxFailures  \* How many failures wait for the end of the request

VARIABLES
    around,     \* The step that each step is inside of. 0 for the request, NotYet before the start.
    lazy,       \* Those of the framework, which are only sent when they say something
    kept,       \* Those that are worth sending
    ended,
    undecided,  \* They failed, and nobody knows yet what that means
    waiting,    \* Failures that wait for the end of the request, the oldest first
    batch,      \* Failures that the end of the request is deciding, one after the other
    alone,      \* Failures that the thread which ended the step is deciding itself
    over,       \* It is known how the request went: it has ended, or is an accepted connection
    sent,       \* The steps in the order in which they were sent
    failed,     \* Only for the properties below: those that failed
    slow        \* Only for the properties below: those that took a moment

vars == <<around, lazy, kept, ended, undecided, waiting, batch, alone, over, sent, failed, slow>>

Steps == 1..N
NotYet == N + 1
Started == {s \in Steps : around[s] # NotYet}
Range(q) == {q[i] : i \in DOMAIN q}

Init ==
    /\ around = [s \in Steps |-> IF s = 1 THEN 0 ELSE NotYet]
    /\ lazy = {}
    /\ kept = {1}
    /\ ended = {}
    /\ undecided = {}
    /\ waiting = <<>>
    /\ batch = <<>>
    /\ alone = {}
    /\ over = FALSE
    /\ sent = <<>>
    /\ failed = {}
    /\ slow = {}

-----------------------------------------------------------------------------

(* The loop of KeepLocked: from a step outwards, until one is kept already *)
RECURSIVE NewlyKept(_, _, _)
NewlyKept(s, where, known) ==
    IF s = 0 \/ s \in known THEN <<>> ELSE <<s>> \o NewlyKept(where[s], where, known)

Ready(s, isEnded, isUndecided, wasSent) ==
    s \in isEnded /\ s \notin isUndecided /\ s \notin Range(wasSent)

(* Keeps a step, and sends all that only waited for this *)
Keep(s, where, isEnded, isUndecided) ==
    LET new == NewlyKept(s, where, kept)
        IsReady(each) == Ready(each, isEnded, isUndecided, sent)
    IN  /\ kept' = kept \cup Range(new)
        /\ sent' = sent \o SelectSeq(new, IsReady)
                 \o IF s \in kept /\ IsReady(s) THEN <<s>> ELSE <<>>

(* Steps get their numbers in the order in which they start *)
Start(s, inside, isLazy) ==
    /\ s \notin Started
    /\ \A earlier \in 1..(s - 1) : earlier \in Started
    /\ inside \in Started
    /\ around' = [around EXCEPT ![s] = inside]
    /\ IF isLazy
       THEN lazy' = lazy \cup {s} /\ UNCHANGED <<kept, sent>>
       ELSE UNCHANGED lazy /\ Keep(s, around', ended, undecided)
    /\ UNCHANGED <<ended, undecided, waiting, batch, alone, over, failed, slow>>

KeepStep(s) ==
    /\ s \in Started
    /\ Keep(s, around, ended, undecided)
    /\ UNCHANGED <<around, lazy, ended, undecided, waiting, batch, alone, over, failed, slow>>

EndWell(s, isSlow) ==
    /\ s \in Started \ ended
    /\ ended' = ended \cup {s}
    /\ slow' = IF isSlow THEN slow \cup {s} ELSE slow
    /\ IF isSlow \/ s \in kept
       THEN Keep(s, around, ended', undecided)
       ELSE UNCHANGED <<kept, sent>>
    /\ UNCHANGED <<around, lazy, undecided, waiting, batch, alone, over, failed>>

(* Finish, and the first part of DecideLater. They take the lock one after the other. *)
EndBadly(s) ==
    /\ s \in Started \ ended
    /\ ended' = ended \cup {s}
    /\ undecided' = undecided \cup {s}
    /\ failed' = failed \cup {s}
    /\ IF over
       THEN alone' = alone \cup {s} /\ UNCHANGED waiting
       ELSE IF Len(waiting) < MaxFailures
            THEN waiting' = Append(waiting, s) /\ UNCHANGED alone
            ELSE /\ waiting' = Append(Tail(waiting), s)
                 /\ alone' = alone \cup {Head(waiting)}
    /\ UNCHANGED <<around, lazy, kept, batch, over, sent, slow>>

EndRequest ==
    /\ ~over
    /\ over' = TRUE
    /\ batch' = waiting
    /\ waiting' = <<>>
    /\ UNCHANGED <<around, lazy, kept, ended, undecided, alone, sent, failed, slow>>

DecideNext ==
    /\ batch # <<>>
    /\ batch' = Tail(batch)
    /\ undecided' = undecided \ {Head(batch)}
    /\ Keep(Head(batch), around, ended, undecided')
    /\ UNCHANGED <<around, lazy, ended, waiting, alone, over, failed, slow>>

DecideAlone(s) ==
    /\ s \in alone
    /\ alone' = alone \ {s}
    /\ undecided' = undecided \ {s}
    /\ Keep(s, around, ended, undecided')
    /\ UNCHANGED <<around, lazy, ended, waiting, batch, over, failed, slow>>

Next ==
    \/ \E s, inside \in Steps, isLazy \in BOOLEAN : Start(s, inside, isLazy)
    \/ \E s \in Steps : KeepStep(s)
    \/ \E s \in Steps, isSlow \in BOOLEAN : EndWell(s, isSlow)
    \/ \E s \in Steps : EndBadly(s)
    \/ EndRequest
    \/ DecideNext
    \/ \E s \in Steps : DecideAlone(s)

(* The app does what it wants. A thread that is deciding goes on. *)
Spec == Init /\ [][Next]_vars /\ WF_vars(DecideNext) /\ \A s \in Steps : WF_vars(DecideAlone(s))

-----------------------------------------------------------------------------

(* No step is sent twice *)
SentOnce == Len(sent) = Cardinality(Range(sent))

(* A step is sent as soon as it is kept, has ended and is decided, and never before that *)
SentWhenReady ==
    Range(sent) = {s \in Started : s \in kept /\ s \in ended /\ s \notin undecided}

(* Whatever is around a kept step is kept, so no step ends up without the one that it belongs under *)
KeptAround == \A s \in kept \ {1} : around[s] \in kept

(* A failure is in exactly one place until it is decided *)
FailuresAreSomewhere ==
    /\ undecided = Range(waiting) \cup Range(batch) \cup alone
    /\ Cardinality(undecided) = Len(waiting) + Len(batch) + Cardinality(alone)

MemoryIsBounded == Len(waiting) <= MaxFailures

AtRest == over /\ batch = <<>> /\ alone = {} /\ Started \subseteq ended

(* When all is over, Vittas got each step that says something, and all that is around it *)
NothingIsMissing ==
    AtRest =>
        /\ 1 \in Range(sent)
        /\ (Started \ lazy) \cup failed \cup slow \subseteq Range(sent)
        /\ \A s \in Range(sent) \ {1} : around[s] \in Range(sent)

(* What was sent stays sent *)
NeverTakenBack == [][Len(sent') >= Len(sent) /\ SubSeq(sent', 1, Len(sent)) = sent]_vars

(* Every failure is decided once the request is over *)
AllIsDecided == \A s \in Steps : (over /\ s \in undecided) ~> (s \notin undecided)

=============================================================================
