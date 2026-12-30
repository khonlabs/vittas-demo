------------------------------ MODULE Pipeline ------------------------------
(***************************************************************************)
(* The threads around a lane, as in src/Send/Pipeline.cs: one packs, one   *)
(* sends, and someone who ends the app waits for both. They sleep on one   *)
(* monitor. This is about whether the right one always wakes up.           *)
(*                                                                         *)
(* What is on its way is only counted here. Lane.tla says that no item     *)
(* gets lost or changes its place.                                         *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    MaxAdds,
    HasTimeouts  \* Without them, it shows that a flush does not need its two seconds as long as Vittas says anything

VARIABLES
    accepted, collected, inHand, waiting, settled,
    pack,      \* What the thread that packs does: "sleeps", "wakes", "takes", "packs", "tells" or "looks"
    asked,     \* Someone wants it to pack now
    send,      \* What the thread that sends does: "looks", "sleeps", "rests", "sends" or "tells"
    vittas,    \* "works", "is away" or "refuses"
    away,      \* The last try did not get through
    lost,      \* The last try of another lane failed in a way that all of them would
    flush,     \* Whoever ends the app: "not yet", "waits", "looks" or "is done"
    goal       \* What was accepted before that

vars == <<accepted, collected, inHand, waiting, settled, pack, asked, send, vittas, away, lost, flush, goal>>
data == <<accepted, collected, inHand, waiting, settled>>

Init ==
    /\ accepted = 0 /\ collected = 0 /\ inHand = 0 /\ waiting = 0 /\ settled = 0
    /\ pack = "sleeps" /\ asked = FALSE
    /\ send = "looks"
    /\ vittas \in {"works", "is away"}
    /\ away = FALSE /\ lost = FALSE
    /\ flush = "not yet" /\ goal = 0

(* Monitor.PulseAll *)
PulsedPack == IF pack = "sleeps" THEN "wakes" ELSE pack
PulsedSend == IF send \in {"sleeps", "rests"} THEN "looks" ELSE send
PulsedFlush == IF flush = "waits" THEN "looks" ELSE flush

Add ==
    /\ accepted < MaxAdds
    /\ accepted' = accepted + 1
    /\ collected' = collected + 1
    /\ UNCHANGED <<inHand, waiting, settled, pack, asked, send, vittas, away, lost, flush, goal>>

(* When a lot is collected *)
Ask ==
    /\ ~asked
    /\ asked' = TRUE
    /\ pack' = PulsedPack
    /\ send' = PulsedSend
    /\ flush' = PulsedFlush
    /\ UNCHANGED <<data, vittas, away, lost, goal>>

(* It packs every second anyway *)
PackWakesUp ==
    /\ pack = "sleeps"
    /\ HasTimeouts
    /\ pack' = "wakes"
    /\ UNCHANGED <<data, asked, send, vittas, away, lost, flush, goal>>

PackForgetsWhoAsked ==
    /\ pack = "wakes"
    /\ asked' = FALSE
    /\ pack' = "takes"
    /\ UNCHANGED <<data, send, vittas, away, lost, flush, goal>>

PackTakes ==
    /\ pack = "takes"
    /\ inHand' = collected
    /\ collected' = 0
    /\ pack' = "packs"
    /\ UNCHANGED <<accepted, waiting, settled, asked, send, vittas, away, lost, flush, goal>>

(* Each item is a batch of its own here *)
PackPosts ==
    /\ pack = "packs"
    /\ IF inHand = 0
       THEN pack' = "tells" /\ UNCHANGED data
       ELSE /\ inHand' = inHand - 1
            /\ waiting' = waiting + 1
            /\ UNCHANGED <<accepted, collected, settled, pack>>
    /\ UNCHANGED <<asked, send, vittas, away, lost, flush, goal>>

PackTells ==
    /\ pack = "tells"
    /\ pack' = "looks"
    /\ send' = PulsedSend
    /\ flush' = PulsedFlush
    /\ UNCHANGED <<data, asked, vittas, away, lost, goal>>

PackLooks ==
    /\ pack = "looks"
    /\ pack' = IF asked THEN "wakes" ELSE "sleeps"
    /\ UNCHANGED <<data, asked, send, vittas, away, lost, flush, goal>>

(* After a try that failed it rests, and only the time ends that *)
SendLooks ==
    /\ send = "looks"
    /\ send' = IF waiting = 0 THEN "sleeps" ELSE IF away THEN "rests" ELSE "sends"
    /\ UNCHANGED <<data, pack, asked, vittas, away, lost, flush, goal>>

RestIsOver ==
    /\ send \in {"rests", "looks"}
    /\ waiting > 0
    /\ away
    /\ send' = "sends"
    /\ UNCHANGED <<data, pack, asked, vittas, away, lost, flush, goal>>

(* "refuses" is an answer that will never be another one, so the batch is given up *)
Answer ==
    /\ send = "sends"
    /\ IF vittas = "is away"
       THEN away' = TRUE /\ UNCHANGED <<waiting, settled, lost>>
       ELSE /\ away' = (vittas = "refuses")
            /\ lost' = FALSE
            /\ waiting' = waiting - 1
            /\ settled' = settled + 1
    /\ send' = "tells"
    /\ UNCHANGED <<accepted, collected, inHand, pack, asked, vittas, flush, goal>>

(* The same thread also sends the other lanes, which take their turns *)
AnswerForAnother ==
    /\ send \in {"looks", "rests"}
    /\ lost' = (vittas # "works")
    /\ send' = "tells"
    /\ UNCHANGED <<data, pack, asked, vittas, away, flush, goal>>

SendTells ==
    /\ send = "tells"
    /\ send' = "looks"
    /\ pack' = PulsedPack
    /\ flush' = PulsedFlush
    /\ UNCHANGED <<data, asked, vittas, away, lost, goal>>

FlushStarts ==
    /\ flush = "not yet"
    /\ goal' = accepted
    /\ asked' = TRUE
    /\ flush' = "looks"
    /\ pack' = PulsedPack
    /\ send' = PulsedSend
    /\ UNCHANGED <<data, vittas, away, lost>>

FlushLooks ==
    /\ flush = "looks"
    /\ flush' = IF settled >= goal \/ away \/ lost THEN "is done" ELSE "waits"
    /\ UNCHANGED <<data, pack, asked, send, vittas, away, lost, goal>>

(* Two seconds *)
FlushGivesUp ==
    /\ flush \in {"waits", "looks"}
    /\ HasTimeouts
    /\ flush' = "is done"
    /\ UNCHANGED <<data, pack, asked, send, vittas, away, lost, goal>>

VittasChanges ==
    /\ vittas' \in {"works", "is away", "refuses"} \ {vittas}
    /\ UNCHANGED <<data, pack, asked, send, away, lost, flush, goal>>

Next ==
    \/ Add \/ Ask
    \/ PackWakesUp \/ PackForgetsWhoAsked \/ PackTakes \/ PackPosts \/ PackTells \/ PackLooks
    \/ SendLooks \/ RestIsOver \/ Answer \/ AnswerForAnother \/ SendTells
    \/ FlushStarts \/ FlushLooks \/ FlushGivesUp
    \/ VittasChanges

Fair ==
    /\ WF_vars(PackWakesUp) /\ WF_vars(PackForgetsWhoAsked) /\ WF_vars(PackTakes)
    /\ WF_vars(PackPosts) /\ WF_vars(PackTells) /\ WF_vars(PackLooks)
    \* Strong, because each lane gets its turn however much the others have
    /\ SF_vars(SendLooks) /\ SF_vars(RestIsOver)
    /\ WF_vars(Answer) /\ WF_vars(SendTells)
    /\ WF_vars(FlushLooks) /\ WF_vars(FlushGivesUp)

Spec == Init /\ [][Next]_vars /\ Fair

-----------------------------------------------------------------------------

Counts == accepted = collected + inHand + waiting + settled

(* The thread that sends never sleeps over a batch, unless the one that packs is about to wake it *)
NobodySleepsOverWork == send = "sleeps" /\ waiting > 0 => pack \in {"packs", "tells"}

(* The one that packs never sleeps when someone has asked *)
NobodyIsIgnored == asked => pack # "sleeps"

(* A flush that waits for something that is over is about to be woken *)
NoWaitForNothing ==
    flush = "waits" /\ (settled >= goal \/ away \/ lost) => send = "tells" \/ pack \in {"packs", "tells"}

(* An app that ends does not wait forever *)
FlushEnds == flush = "looks" ~> flush = "is done"

(* Whatever happened before, all that was measured is over at some point if Vittas answers from then on *)
AllArrives == <>[](vittas # "is away") => <>[](settled = accepted)

=============================================================================
