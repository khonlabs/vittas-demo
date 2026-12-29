-------------------------------- MODULE Lane --------------------------------
(***************************************************************************)
(* One kind of data on its way to Vittas, as in src/Send/Lane.cs.          *)
(*                                                                         *)
(* Every action is one method, which holds the lock as long as it runs.    *)
(* Threads can call them in any order, except that one thread packs and    *)
(* one sends. ModelTests compares this with the real class.                *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
    MaxAdds,    \* How often the app adds something, so that there is an end
    Items,      \* The limits of the lane
    Weight,
    Bytes,
    MaxWeight,  \* Of one item
    MaxBytes    \* Of one batch

VARIABLES
    adds,          \* How often the app has tried to add something
    collected,     \* The items that were taken in, as the numbers in which they came
    weight,        \* Of all that is collected
    inHand,        \* What the thread that packs has
    waiting,       \* The batches, each with its items and those that were dropped right after it
    settled,       \* How many items are over
    dropped,       \* What nobody has been told about yet
    accepted,      \* How many items were taken in
    arrived,       \* Only for the properties below: what Vittas got, in order
    lost,          \* Only for the properties below: the items that Vittas will never get
    told           \* Only for the properties below: how many dropped ones people were told about

vars == <<adds, collected, weight, inHand, waiting, settled, dropped, accepted, arrived, lost, told>>
ghosts == <<arrived, lost, told>>

Range(q) == {q[i] : i \in DOMAIN q}
First(q, n) == SubSeq(q, 1, n)
After(q, n) == SubSeq(q, n + 1, Len(q))

RECURSIVE Sum(_, _)
Sum(Of(_), q) == IF q = <<>> THEN 0 ELSE Of(Head(q)) + Sum(Of, Tail(q))

SizeOf(batch) == batch.bytes
WaitingBytes == Sum(SizeOf, waiting)

Init ==
    /\ adds = 0
    /\ collected = <<>>
    /\ weight = 0
    /\ inHand = <<>>
    /\ waiting = <<>>
    /\ settled = 0
    /\ dropped = 0
    /\ accepted = 0
    /\ arrived = <<>>
    /\ lost = {}
    /\ told = 0

Add(heavy, isEssential) ==
    LET share == IF isEssential THEN 2 ELSE 1
    IN  /\ adds < MaxAdds
        /\ adds' = adds + 1
        /\ IF Len(collected) >= share * Items \/ weight >= share * Weight
           THEN dropped' = dropped + 1 /\ UNCHANGED <<collected, weight, accepted>>
           ELSE /\ accepted' = accepted + 1
                /\ collected' = Append(collected, accepted')
                /\ weight' = weight + heavy
                /\ UNCHANGED dropped
        /\ UNCHANGED <<inHand, waiting, settled, arrived, lost, told>>

(* The thread that packs has handed back all that it took before *)
Take ==
    /\ inHand = <<>>
    /\ collected # <<>>
    /\ inHand' = collected
    /\ collected' = <<>>
    /\ weight' = 0
    /\ UNCHANGED <<adds, waiting, settled, dropped, accepted, arrived, lost, told>>

(* No bytes when the items could not be packed *)
Post(count, bytes) ==
    LET items == First(inHand, count)
        last == Len(waiting)
    IN  /\ count \in 1..Len(inHand)
        /\ inHand' = After(inHand, count)
        /\ IF bytes > 0 /\ WaitingBytes + bytes <= Bytes
           THEN /\ waiting' = Append(waiting, [items |-> items, bytes |-> bytes, followers |-> 0])
                /\ UNCHANGED <<settled, dropped, lost>>
           ELSE /\ dropped' = IF bytes = 0 THEN dropped ELSE dropped + count
                /\ lost' = lost \cup Range(items)
                /\ IF last = 0
                   THEN settled' = settled + count /\ UNCHANGED waiting
                   ELSE /\ waiting' = [waiting EXCEPT ![last].followers = @ + count]
                        /\ UNCHANGED settled
        /\ UNCHANGED <<adds, collected, weight, accepted, arrived, told>>

(* The oldest batch arrived, or Vittas never wants it *)
Settle(hasArrived) ==
    /\ waiting # <<>>
    /\ waiting' = Tail(waiting)
    /\ settled' = settled + Len(Head(waiting).items) + Head(waiting).followers
    /\ IF hasArrived
       THEN arrived' = arrived \o Head(waiting).items /\ UNCHANGED lost
       ELSE lost' = lost \cup Range(Head(waiting).items) /\ UNCHANGED arrived
    /\ UNCHANGED <<adds, collected, weight, inHand, dropped, accepted, told>>

TakeDropped ==
    /\ dropped > 0
    /\ dropped' = 0
    /\ told' = told + dropped
    /\ UNCHANGED <<adds, collected, weight, inHand, waiting, settled, accepted, arrived, lost>>

Next ==
    \/ \E heavy \in 1..MaxWeight, isEssential \in BOOLEAN : Add(heavy, isEssential)
    \/ Take
    \/ \E count \in 1..(2 * Items), bytes \in 0..MaxBytes : Post(count, bytes)
    \/ \E hasArrived \in BOOLEAN : Settle(hasArrived)
    \/ TakeDropped

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------

RECURSIVE ItemsOf(_)
ItemsOf(batches) == IF batches = <<>> THEN <<>> ELSE Head(batches).items \o ItemsOf(Tail(batches))

(* All that is on its way, the oldest first *)
OnTheWay == ItemsOf(waiting) \o inHand \o collected

InOrder(q) == \A i, j \in DOMAIN q : i < j => q[i] < q[j]

(* Nothing arrives twice or before something older, whatever happens *)
FirstInFirstOut == InOrder(arrived \o OnTheWay)

(* Each item that was taken in has arrived, is on its way, or is known to be lost *)
NothingVanishes ==
    /\ Range(arrived) \cup lost \cup Range(OnTheWay) = 1..accepted
    /\ lost \cap (Range(arrived) \cup Range(OnTheWay)) = {}

(* Someone who waits until as many are settled as were accepted knows that all of those are over *)
SettledIsTheOldest == \A item \in 1..settled : item \in Range(arrived) \cup lost

(* When nothing is on its way any more, that wait ends *)
WaitEnds == OnTheWay = <<>> => settled = accepted

FollowersOf(batch) == batch.followers
CountsAreRight ==
    settled + Len(OnTheWay) + Sum(FollowersOf, waiting) = accepted

(* Every item that did not arrive because there was no room is counted, so people are told *)
RefusedIsCounted == dropped + told >= adds - accepted

MemoryIsBounded ==
    /\ Len(collected) <= 2 * Items
    /\ weight < 2 * Weight + MaxWeight
    /\ WaitingBytes <= Bytes
    /\ Len(inHand) <= 2 * Items

=============================================================================
