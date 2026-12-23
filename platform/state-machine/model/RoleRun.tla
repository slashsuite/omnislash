---------------------------- MODULE RoleRun ----------------------------
\* One team role's runs, its inbox, and the actors that share them: deliveries (`ob send`, a handoff, the tick's own),
\* the tick that ends a run, and a person's `ob role end`. Each T3 call and each store write is its own step, so TLC
\* tries a send at every point of an end. Run it with `bunx moon run state-machine:tlc`; README.md has the rules,
\* the mutants and what is left out.
\*
\* Hold and Recheck are the two halves of the guard in the code: the hold both sides take (apps/cli/src/role-hold.ts)
\* and the end pass's second look inside it (apps/cli/src/role-end.ts). Both FALSE is the code before the guard.
EXTENDS Naturals, TLC

CONSTANTS Msgs, Deliveries, MaxRun, MaxCrash, Hold, Recheck

VARIABLES
  rst, settled, busy,          \* per run: its row, whether its thread is settled, whether a turn is in flight
  stored, read,                \* messages in the inbox, and those marked read
  queue,                       \* per message: the run whose T3 queue holds it, or 0
  got,                         \* messages a start brief listed, or a turn of an open run took
  dropped,                     \* messages a person's `ob role end` left in the queue (their choice), or that went with a thread T3 lost
  pc, cur, todo, sent, why,    \* each actor's step, the run it read, its messages, and the tick's reason to end
  hold, crashes, lateSend,
  lost, miss, gone             \* per run: whether this T3 no longer knows its thread, whether a read recorded that miss,
                               \* and whether the run ended because its thread was missing
vars == <<rst, settled, busy, stored, read, queue, got, dropped, pc, cur, todo, sent, why, hold, crashes, lateSend, lost, miss, gone>>
runs == <<rst, settled, busy, lost, miss, gone>>
seen == <<lost, miss, gone>>
msgs == <<stored, read, queue, got, dropped>>
rest == <<crashes, lateSend>>

Runs == 1..MaxRun
Actors == Deliveries \cup {"tick", "person"}
Unread == stored \ read
Active == {n \in Runs : rst[n] \in {"launching", "open"}}   \* role-run.ts: the partial unique index on an unended row
Queued(n) == {m \in Msgs : queue[m] = n}
Live(n) == rst[n] = "open" /\ ~settled[n]

Init ==
  /\ rst \in {[n \in Runs |-> "none"], [n \in Runs |-> IF n = 1 THEN "open" ELSE "none"]}
  /\ settled = [n \in Runs |-> FALSE] /\ busy = [n \in Runs |-> FALSE]
  /\ stored = {} /\ read = {} /\ got = {} /\ dropped = {} /\ queue = [m \in Msgs |-> 0]
  /\ pc = [a \in Actors |-> "idle"] /\ cur = [a \in Actors |-> 0]
  /\ todo = [d \in Deliveries |-> {}] /\ sent = [d \in Deliveries |-> {}]
  /\ why = "idle" /\ hold = "free" /\ crashes = 0 /\ lateSend = FALSE
  /\ lost = [n \in Runs |-> "no"] /\ miss = [n \in Runs |-> FALSE] /\ gone = [n \in Runs |-> FALSE]

\* --- the hold ---
Take(a) == IF Hold THEN hold = "free" /\ hold' = a ELSE UNCHANGED hold
Drop(a) == hold' = IF hold = a THEN "free" ELSE hold
Goto(a, step) == pc' = [pc EXCEPT ![a] = step]
Leave(a) == Goto(a, "idle") /\ cur' = [cur EXCEPT ![a] = 0] /\ Drop(a)

\* --- T3 and the senders ---
Store(m) == m \notin stored /\ stored' = stored \cup {m}
  /\ UNCHANGED <<runs, read, queue, got, dropped, pc, cur, todo, sent, why, hold, rest>>
\* T3 starts a turn on a queued message. It does so for a settled thread too, and that turn is an ended run's.
Turn(n) == ~busy[n] /\ \E m \in Queued(n) :
  /\ busy' = [busy EXCEPT ![n] = TRUE] /\ queue' = [queue EXCEPT ![m] = 0]
  /\ got' = IF Live(n) THEN got \cup {m} ELSE got
  /\ UNCHANGED <<seen, rst, settled, stored, read, dropped, pc, cur, todo, sent, why, hold, rest>>
TurnEnds(n) == busy[n] /\ busy' = [busy EXCEPT ![n] = FALSE]
  /\ UNCHANGED <<seen, rst, settled, msgs, pc, cur, todo, sent, why, hold, rest>>

\* --- a delivery: deliverToRole (role-deliver.ts) and startRoleRun (commands/role.ts) ---
DStart(d) == pc[d] = "idle" /\ Unread # {} /\ Take(d) /\ Goto(d, "open")
  /\ UNCHANGED <<runs, msgs, cur, todo, sent, why, rest>>
\* Reads the open run. One with no thread yet is refused.
DOpen(d) == pc[d] = "open" /\ UNCHANGED <<runs, msgs, todo, sent, why, rest>>
  /\ IF Active = {} THEN Goto(d, "mark") /\ UNCHANGED <<seen, cur, hold>>
     ELSE LET n == CHOOSE n \in Active : TRUE IN
       IF rst[n] = "launching" THEN Leave(d)
       ELSE Goto(d, "thread") /\ cur' = [cur EXCEPT ![d] = n] /\ UNCHANGED hold
\* Reads its thread: live is reused (and its miss cleared), settled ends the run as gone. A thread T3 no longer knows
\* is a miss: the first is recorded and the delivery leaves, sending nothing; a second ends the run as gone.
DThread(d) == pc[d] = "thread" /\ UNCHANGED <<settled, busy, lost, msgs, todo, sent, why, rest>>
  /\ IF lost[cur[d]] = "lost" /\ ~miss[cur[d]]
       THEN miss' = [miss EXCEPT ![cur[d]] = TRUE] /\ Leave(d) /\ UNCHANGED <<rst, gone>>
     ELSE IF settled[cur[d]] \/ lost[cur[d]] = "lost"
       THEN rst' = [rst EXCEPT ![cur[d]] = "ended"] /\ Goto(d, "mark") /\ UNCHANGED <<miss, cur, hold>>
            /\ gone' = [gone EXCEPT ![cur[d]] = lost[cur[d]] = "lost"]
     ELSE miss' = [miss EXCEPT ![cur[d]] = FALSE] /\ Goto(d, "list") /\ UNCHANGED <<rst, cur, hold, gone>>
DMark(d) == pc[d] = "mark" /\ UNCHANGED <<seen, settled, busy, msgs, todo, sent, why, rest>>
  /\ IF Active # {} THEN Leave(d) /\ UNCHANGED rst
     ELSE \E n \in Runs : /\ rst[n] = "none" /\ \A k \in Runs : k < n => rst[k] # "none"
                          /\ rst' = [rst EXCEPT ![n] = "launching"] /\ cur' = [cur EXCEPT ![d] = n]
                          /\ Goto(d, "brief") /\ UNCHANGED hold
DBrief(d) == pc[d] = "brief" /\ todo' = [todo EXCEPT ![d] = Unread] /\ Goto(d, "launch")
  /\ UNCHANGED <<runs, msgs, cur, sent, why, hold, rest>>
DLaunch(d) == pc[d] = "launch" /\ busy' = [busy EXCEPT ![cur[d]] = TRUE] /\ got' = got \cup todo[d] /\ Goto(d, "record")
  /\ UNCHANGED <<seen, rst, settled, stored, read, queue, dropped, cur, todo, sent, why, hold, rest>>
\* Records the thread; a run ended meanwhile gets its new thread settled.
DRecord(d) == pc[d] = "record" /\ UNCHANGED <<seen, busy, msgs, why, rest>>
  /\ IF rst[cur[d]] = "launching"
       THEN rst' = [rst EXCEPT ![cur[d]] = "open"] /\ sent' = [sent EXCEPT ![d] = todo[d]]
            /\ todo' = [todo EXCEPT ![d] = {}] /\ Goto(d, "read") /\ UNCHANGED <<seen, settled, cur, hold>>
       ELSE settled' = [settled EXCEPT ![cur[d]] = TRUE] /\ todo' = [todo EXCEPT ![d] = {}] /\ Leave(d) /\ UNCHANGED <<seen, rst, sent>>
DList(d) == pc[d] = "list" /\ UNCHANGED <<runs, msgs, sent, why, rest>>
  /\ IF Unread = {} THEN Leave(d) /\ UNCHANGED todo
     ELSE todo' = [todo EXCEPT ![d] = Unread] /\ Goto(d, "send") /\ UNCHANGED <<seen, cur, hold>>
\* A send to a thread T3 no longer knows is refused: what T3 took is marked read and the rest stays unread.
DSend(d) == pc[d] = "send" /\ IF lost[cur[d]] = "lost"
  THEN read' = read \cup sent[d] /\ sent' = [sent EXCEPT ![d] = {}] /\ todo' = [todo EXCEPT ![d] = {}] /\ Leave(d)
       /\ UNCHANGED <<runs, stored, queue, got, dropped, why, rest>>
  ELSE \E m \in todo[d] :
  /\ queue' = [queue EXCEPT ![m] = cur[d]] /\ lateSend' = (lateSend \/ ~Live(cur[d]))
  /\ todo' = [todo EXCEPT ![d] = @ \ {m}] /\ sent' = [sent EXCEPT ![d] = @ \cup {m}]
  /\ Goto(d, IF todo[d] = {m} THEN "read" ELSE "send")
  /\ UNCHANGED <<runs, stored, read, got, dropped, cur, why, hold, crashes>>
\* Marks what T3 took as read, then lists the inbox once more.
DRead(d) == pc[d] = "read" /\ read' = read \cup sent[d] /\ sent' = [sent EXCEPT ![d] = {}] /\ Goto(d, "list")
  /\ UNCHANGED <<runs, stored, queue, got, dropped, cur, todo, why, hold, rest>>
Delivery(d) == DStart(d) \/ DOpen(d) \/ DThread(d) \/ DMark(d) \/ DBrief(d) \/ DLaunch(d) \/ DRecord(d)
               \/ DList(d) \/ DSend(d) \/ DRead(d)

\* --- the tick: endPass (role-end.ts). The last run never ends, so the bound on runs is not a lost message ---
\* A quiet run is due: asked for its note, which is a turn. "context" also stands for an idle end under the night lock:
\* neither looks at unread messages. A run whose thread is already settled has nothing to ask.
TDue == pc["tick"] = "idle" /\ UNCHANGED <<seen, rst, settled, msgs, todo, sent, hold, rest>>
  /\ \E n \in Runs \ {MaxRun}, w \in {"idle", "context"} :
       /\ rst[n] = "open" /\ why' = w /\ cur' = [cur EXCEPT !["tick"] = n] /\ Goto("tick", "note")
       /\ IF settled[n] THEN UNCHANGED busy
          ELSE ~busy[n] /\ Queued(n) = {} /\ (w = "idle" => Unread = {}) /\ busy' = [busy EXCEPT ![n] = TRUE]
\* The note is in and its turn is over. A hold that stays taken keeps the run for the next tick.
TTake == pc["tick"] = "note" /\ (settled[cur["tick"]] \/ ~busy[cur["tick"]]) /\ UNCHANGED <<runs, msgs, todo, sent, why, rest>>
  /\ IF Hold /\ hold # "free" THEN Leave("tick")
     ELSE Take("tick") /\ Goto("tick", IF Recheck THEN "thread" ELSE "settle") /\ UNCHANGED cur
TLook(step, next, keep) == pc["tick"] = step /\ UNCHANGED <<runs, msgs, todo, sent, why, rest>>
  /\ IF keep THEN Leave("tick") ELSE Goto("tick", next) /\ UNCHANGED <<seen, cur, hold>>
TThread == TLook("thread", IF settled[cur["tick"]] THEN "end" ELSE "queue",
                 rst[cur["tick"]] # "open" \/ (~settled[cur["tick"]] /\ busy[cur["tick"]]))
TQueue == TLook("queue", "inbox", Queued(cur["tick"]) # {})
TInbox == TLook("inbox", "settle", why = "idle" /\ Unread # {})
\* T3 refuses to settle a thread with a turn in flight, but not one with a queued message.
TSettle == pc["tick"] = "settle" /\ UNCHANGED <<seen, rst, busy, msgs, todo, sent, why, rest>>
  /\ IF busy[cur["tick"]] THEN Leave("tick") /\ UNCHANGED settled
     ELSE settled' = [settled EXCEPT ![cur["tick"]] = TRUE] /\ Goto("tick", "end") /\ UNCHANGED <<seen, cur, hold>>
\* Eligible context ends keep the hold across release, marker creation and launch.
\* Leave also models a pause, night lock or refusal before taking a marker.
AfterEnd(a) == Leave(a) \/ (settled[cur[a]] /\ rst[cur[a]] = "open" /\ Goto(a, "handoff") /\ UNCHANGED <<cur, hold>>)
Handoff(a) == pc[a] = "handoff" /\ UNCHANGED <<seen, settled, busy, msgs, todo, sent, why, rest>>
  /\ IF Active # {} THEN Leave(a) /\ UNCHANGED rst
     ELSE \E n \in Runs : /\ rst[n] = "none" /\ \A k \in Runs : k < n => rst[k] # "none"
                          /\ rst' = [rst EXCEPT ![n] = "launching"] /\ cur' = [cur EXCEPT ![a] = n]
                          /\ Goto(a, "successor") /\ UNCHANGED hold
Successor(a) == pc[a] = "successor" /\ Leave(a) /\ UNCHANGED <<seen, settled, busy, stored, queue, dropped, todo, sent, why, rest>>
  /\ rst' = [rst EXCEPT ![cur[a]] = "open"] /\ read' = stored /\ got' = got \cup Unread
Rotate(a) == Handoff(a) \/ Successor(a)
TEnd == pc["tick"] = "end" /\ rst' = [rst EXCEPT ![cur["tick"]] = "ended"] /\ (IF why = "context" THEN AfterEnd("tick") ELSE Leave("tick"))
  /\ UNCHANGED <<seen, settled, busy, msgs, todo, sent, why, rest>>
\* A refused read in the end pass (endHeld, under the hold): the first miss is recorded, a second ends the run as gone.
TMiss == pc["tick"] = "idle" /\ (Hold => hold = "free")
  /\ UNCHANGED <<settled, busy, lost, msgs, pc, cur, todo, sent, why, hold, rest>>
  /\ \E n \in Runs \ {MaxRun} : rst[n] = "open" /\ lost[n] = "lost"
       /\ IF miss[n] THEN rst' = [rst EXCEPT ![n] = "ended"] /\ gone' = [gone EXCEPT ![n] = TRUE] /\ UNCHANGED miss
          ELSE miss' = [miss EXCEPT ![n] = TRUE] /\ UNCHANGED <<rst, gone>>
Tick == TMiss \/ TDue \/ TTake \/ TThread \/ TQueue \/ TInbox \/ TSettle \/ TEnd

\* --- a person: endOpenRoleRun (commands/role.ts). Waits for the hold; queued messages do not refuse it ---
PStart(n) == pc["person"] = "idle" /\ n \in Active \ {MaxRun} /\ Take("person") /\ Goto("person", "settle")
  /\ cur' = [cur EXCEPT !["person"] = n] /\ UNCHANGED <<runs, msgs, todo, sent, why, rest>>
PSettle == pc["person"] = "settle" /\ Goto("person", "end")
  /\ settled' = [settled EXCEPT ![cur["person"]] = @ \/ (rst[cur["person"]] = "open" /\ ~busy[cur["person"]])]
  /\ dropped' = dropped \cup Queued(cur["person"])
  /\ UNCHANGED <<seen, rst, busy, stored, read, queue, got, cur, todo, sent, why, hold, rest>>
PEnd == pc["person"] = "end" /\ rst' = [rst EXCEPT ![cur["person"]] = "ended"] /\ AfterEnd("person")
  /\ UNCHANGED <<seen, settled, busy, msgs, todo, sent, why, rest>>
Person == (\E n \in Runs : PStart(n)) \/ PSettle \/ PEnd

\* --- a crash, between any two steps. Only then can the hold lapse: a live holder never outlasts it ---
Crash(a) == pc[a] # "idle" /\ crashes < MaxCrash /\ crashes' = crashes + 1 /\ cur[a] # MaxRun
  /\ Goto(a, "idle") /\ cur' = [cur EXCEPT ![a] = 0] /\ hold' = (IF hold = a THEN "lapsing" ELSE hold)
  /\ todo' = [d \in Deliveries |-> IF d = a THEN {} ELSE todo[d]]
  /\ sent' = [d \in Deliveries |-> IF d = a THEN {} ELSE sent[d]]
  /\ UNCHANGED <<runs, msgs, why, lateSend>>
Lapse == hold = "lapsing" /\ hold' = "free" /\ UNCHANGED <<runs, msgs, pc, cur, todo, sent, why, rest>>

\* T3 stops knowing an open run's thread once, and may know it again (a restart, a moved T3), so a miss may be cleared.
\* What its queue held goes with it: T3's loss, which no rule here can undo.
Vanish(n) == n # MaxRun /\ rst[n] = "open" /\ lost[n] = "no" /\ lost' = [lost EXCEPT ![n] = "lost"]
  /\ dropped' = dropped \cup Queued(n) /\ queue' = [m \in Msgs |-> IF queue[m] = n THEN 0 ELSE queue[m]]
  /\ UNCHANGED <<rst, settled, busy, miss, gone, stored, read, got, pc, cur, todo, sent, why, hold, rest>>
Return(n) == lost[n] = "lost" /\ lost' = [lost EXCEPT ![n] = "back"]
  /\ UNCHANGED <<rst, settled, busy, miss, gone, msgs, pc, cur, todo, sent, why, hold, rest>>

Next == (\E n \in Runs : Vanish(n) \/ Return(n)) \/ (\E m \in Msgs : Store(m)) \/ (\E n \in Runs : Turn(n) \/ TurnEnds(n)) \/ (\E d \in Deliveries : Delivery(d))
        \/ Rotate("tick") \/ Rotate("person") \/ Tick \/ Person \/ (\E a \in Actors : Crash(a)) \/ Lapse

\* Deliveries and the tick keep coming, turns end, and a person clears a launch that died (its refusal says how).
Fair == /\ WF_vars(Rotate("tick")) /\ WF_vars(Rotate("person"))
        /\ \A d \in Deliveries : WF_vars(Delivery(d))
        /\ \A n \in Runs : WF_vars(Turn(n)) /\ WF_vars(TurnEnds(n))
        /\ WF_vars(TMiss \/ TTake \/ TThread \/ TQueue \/ TInbox \/ TSettle \/ TEnd) /\ WF_vars(PSettle \/ PEnd) /\ WF_vars(Lapse)
        /\ SF_vars(\E n \in Runs : rst[n] = "launching" /\ PStart(n))
SafetySpec == Init /\ [][Next]_vars
Spec == SafetySpec /\ Fair

\* Rename messages and deliveries independently, only for safety checks.
Symmetry == {[x \in Msgs \cup Deliveries |-> IF x \in Msgs THEN pm[x] ELSE pd[x]] :
             pm \in Permutations(Msgs), pd \in Permutations(Deliveries)}

\* Only TInbox and TEnd read why. Once the tick is idle, TDue overwrites it
\* before either can run. No invariant depends on the previous reason.
SafetyView == <<runs, msgs, pc, cur, todo, sent, hold, rest,
                IF pc["tick"] = "idle" THEN "idle" ELSE why>>

\* --- the rules ---
TypeOK == /\ read \subseteq stored /\ rst \in [Runs -> {"none", "launching", "open", "ended"}]
          /\ hold \in Actors \cup {"free", "lapsing"} /\ queue \in [Msgs -> 0..MaxRun]
          /\ lost \in [Runs -> {"no", "lost", "back"}] /\ miss \in [Runs -> BOOLEAN] /\ gone \in [Runs -> BOOLEAN]
\* A run ends because its thread is missing only after an earlier read recorded the miss: never on the first.
GoneOnSecondMiss == \A n \in Runs : gone[n] => miss[n]
NeverLost == \A m \in read : m \in got \cup dropped \/ (queue[m] # 0 /\ Live(queue[m]))
NoSendToEnded == ~lateSend
OneOpenRun == \A a, b \in Runs : {rst[a], rst[b]} \subseteq {"launching", "open"} => a = b
EventuallyRead == \A m \in Msgs : m \in stored ~> m \in read
=============================================================================
