# Gate invariants

The rules the test gate holds itself to. Version 6b, 10 Dec 2026. Version 3 corrected two rows against the
tree as it stood at v17 and named the per-file static floor's anchor. Version 4 adds three things: the
rule that the generator may write floor fields and nothing else, the limit that an unmarked entry which
prints its lines cannot carry a floor at all, and a closing section on the evidence a fix needs before it
counts - a bite that changed the input, and a scanner that proved it scanned. Version 5 adds one rule to §6
and one worked example to §2.3, both measured on the money review: a guard that recomputes the value it
checks, or that runs after a statement which cannot half-succeed, cannot be the thing that catches a loss.
Version 6b is a citation pass with three rules added. The sweep found three file and line references in
the whole document, and one of them had drifted twice: the section cited a check that had since been
fixed, so the example was wrong about the code as well as about where the code sits. The other two were
right about the code and wrong about the coordinate. All three are now the function or the statement they
named, and the document carries no line reference at all. That pass is recorded here as a lesson and not
as housekeeping: a citation that needs maintaining is a citation that will be wrong, and the one that had
drifted had been quietly teaching the wrong thing for a version. The three rules are §6.4, a count that
reports what a migration did must count what changed; §6.5, a refusal must name the row it refused; and
§6.6, a test that walks a path must read the surface that shows the money, not only the counter beside it.
The §6 preamble no longer states a count it had already outgrown.

Every name, path and count below was checked against the tree, not recalled.

Short version: **a number a script can type is never the verdict on its own.**

---

## 1. What a marked entry in `test/suite.json` must carry

| field | on an entry with | rule |
| --- | --- | --- |
| `assertions: <int>` | `"protocol": 1` | Required, >= 1. Missing is a red run, not a skipped check. `0` is rejected exactly like a missing value: see §2.4. |
| `cases: <int>` | `"protocol": "tap"` | Required, >= 1. Compared to `# tests` exactly. `0` is rejected the same way. |
| at least one `assert.` call site | `"protocol": "tap"` | Required. The per-file static floor starts at 1, never 0, so a test containing no assertion at all cannot pass every other rule by reporting `# tests 1, # pass 1`. That floor is anchored per file in `test/tap-assert-floors.json`; a node:test file missing from that file has no floor at all, so a new tap entry is refused until it has one. |
| `asserts_nothing: "<why>"` | any | Only for a script that runs and checks nothing. Then the script must print zero assertion lines and report `asserted: 0`. A reviewed fact, never a reason the script writes at run time. **The number of entries carrying it is itself counted and may only fall.** |
| `allow_skipped: <int>` | `"protocol": "tap"` | Exact, not a ceiling. **The number of entries carrying it is counted and may only fall.** |
| `gate_self: true` | exactly two paths | `tests/gate-formats.test.mjs` and `tests/gate-tap.test.mjs`, nothing else. Their fixtures are failure-shaped, so the prose parsers cannot judge them. |
| no marker | any | Unconverted. Judged the old way, and listed in `test/unmarked.txt`. The list is compared against `test/unmarked-baseline.txt`, which a person creates once. A run with that file absent is red: it may not create it. |

**An unmarked entry that prints its lines cannot carry a floor.** The harness measures an unmarked
entry's floor from the number the script states about itself, and a script that prints its assertions line
by line states none, so that number is zero. `tests/suite-coverage.test.mjs` is the case: it prints every
assertion it runs, it guards the suite, and it had no floor at all until it was converted. Converting is
the only way to protect a line-printing entry; there is no floor to give it while it stays unmarked.

A marker is a claim the harness checks, never a permission:

- `protocol: 1` on a script that does not call the helper is red (no `##GATE##` line).
- `protocol: "tap"` on a script that is not node:test is red (no TAP block).
- `gate_self` on an entry without a `protocol` marker is inert, so it cannot be used to relax an
  unconverted script.

**`gate_self` protects the set, not the contents.** It is the one marker that turns the prose parsers off
for a file, so a product assertion added to one of those two files because the plumbing is already there
would be judged on exit status and the helper's count alone, with no identity and no canonical agreement.
The guard is that neither gate_self file imports anything outside `test/`. Both import only node builtins,
`../test/gate-rules.cjs` and `../test/helpers/assert.cjs`, so the rule is true today and costs one line.

## 2. What makes a floor legitimate

1. **Measured, not typed.** Written by `test/floors.mjs` from a green run. A floor nobody measured is a
   guess with a number attached.
2. **Directional.** The generator may only raise. Lowering is a hand edit in a visible diff, with the
   reason in the commit message. Regenerating must never be able to lower a floor.
3. **Anchored.** What the check compares against must be a file the generator never writes. A number
   regenerated in the same pass as its own check cannot fail, and a check that cannot fail is worse than
   no check, because it reads as one. A missing anchor is a red run, never a reason to write one: a run
   that recreates its own anchor has none. The money drift check is the worked case, and it is a worked
   case because it was fixed: as it stood, the check in the money loop of `server/schema-check.js`
   recomputed `ROUND(column * 100)` and compared it to the twin that the trigger had filled with that same
   formula, so it could not see the defect it existed for - a pounds column holding a fraction of a
   piastre - and a database where `listings.rent_deposit` held 250.004 and its twin held 25000 came back
   with zero warnings. What replaced it, in the same loop, asserts the thing the trigger cannot make true,
   `ABS(column * 100 - ROUND(column * 100)) > 1e-6`, and reports it as a problem rather than a warning.
   That replacement is the shape this rule asks for; the old version is kept here because the rule was
   written from it.
4. **Present.** An entry that should carry a floor and does not is a red run. Not a warning, not a skip.
   A floor of `0` is not a floor: it satisfies the presence check and can never be breached, because
   nothing measures below zero. `0` is rejected exactly like a missing value, in the entry and in the
   per-file static floor.
5. **Comparable.** `assertions` counts helper calls. `cases` counts `# tests`. A static `assert.` count is
   a lower bound on written assertions. These three are never compared to each other.
6. **What a floor does not promise.** It is a floor on the number of checks, not on their strength. It
   catches a script that shrank, not one that got noisier (one call over a longer loop is worth more), and
   it says nothing about a script that got slower.
7. **A floor is a ratchet, not a bar.** It records what an entry measured on a green run and refuses to
   let it fall. It is not a bar for admission: an entry that arrives with one assertion gets a floor of 1
   and satisfies every rule above. Do not fix that with a numeric minimum, because a threshold invites
   writing forty trivial assertions to clear it, which is the same disease wearing a hat. The judgement
   about a new entry belongs to review, and review compares the new entry's floor to the other entries in
   its `area`. **A floor cannot make that judgement for you, and it must not be read as having made it.**

8. **The generator may write floors and nothing else.** `test/floors.mjs` rewrites `test/suite.json`,
   which is the file §3 calls the one input a running script cannot type, and every permission in §1
   lives there. A permission is not a floor. The generator may change the numeric floor fields; any other
   field it would have changed is a failure that tells a person to edit the file by hand. A generated run
   that can add or remove a permission has made the reviewed file unreviewed.

## 3. What the gate may trust, and what it must compute

| input | what it is | what has to corroborate it |
| --- | --- | --- |
| exit status | a claim | nothing. Never sufficient alone. |
| the summary the script types | a claim | the helper's count, and the printed lines |
| the helper's `##GATE##` count | a claim about itself | printed assertion lines, both directions, plus the canonical `SUMMARY` line and the nonce |
| the TAP block | the runner's own numbers | the arithmetic identity, column-0 `ok`/`not ok` lines, `# tests >= 1` |
| printed assertion lines | the one thing the gate computes for itself | nothing. This is the evidence. |
| fields in `test/suite.json` | a reviewed fact | nothing. This is the only input the running script cannot type. |

The last row is why `asserts_nothing`, `allow_skipped`, `gate_self` and every floor live in the suite
file and not in the output. If a value has to be trustworthy and the script must not be able to choose
it, it belongs in the reviewed file. The two permissions are themselves counted for the same reason: a
permission that can be granted silently is not a permission, it is a default.

Corollaries that have already bitten once each:

- A converted script prints its summary from the module's counters, never from a local variable.
  Otherwise the agreement between the two is luck.
- Exactly one `##GATE##` line and exactly one canonical `SUMMARY` line. Two of either is red.
- A gate self-test is not an ordinary child of the gate. Its fixtures are data, not evidence.

## 4. The three numbers

Reported separately, each with its denominator, never summed:

- **checks**: assertions printed line by line, verified against the helper's count
- **cases**: node:test cases from the TAP block, verified against its own arithmetic
- **unconverted**: entries still judged on a number they state themselves, in files **and in weight**
  (the checks those files state about themselves)

They are not convertible. node:test exposes no per-assertion count to any reporter, so a case count can
never become a check count without rewriting the file.

## 5. What this does not prove

Say these out loud rather than letting the numbers imply more:

- A failure printed by hand in a shape nobody knows about is invisible to both sides.
- An assertion whose condition is the literal `true` counts exactly like a real one.
- A label that promises more than its condition checks is not caught here.
- A green run says every check that ran passed. It does not say the checks were the right ones.
- A node:test file that checks nothing and one that checks something produce the same TAP block when
  both pass. Only the static `assert.` count tells them apart, and only if that file has a floor.

## 6. Before a fix counts

Rules about the evidence for a fix, each learned from something that read as proof and was not.

1. **Every fix needs a bite, and every bite needs proof it changed the input.** A mutation that leaves the
   input unchanged runs the guard against the same data and comes back green for the same reason it was
   green before. Twice in one session a break attempt targeted an entry that was already at its floor, so
   the mutation never executed, and the green read as proof of the guard. The evidence is the changed
   value, not the exit code: a bite is not done until the input is shown to have moved and the guard is
   shown to have noticed.
2. **A scanner must prove it found something.** A test that greps the tree passes for the wrong reason the
   moment its pattern stops matching, because every downstream assertion over an empty result is
   vacuously true. So a scanning test asserts its own yield first: how many targets it found, and which of
   them matter by name. The first ON CONFLICT sweep missed four real targets because it read
   `sqlite_master.sql`, where an inline `UNIQUE` or `PRIMARY KEY` leaves an autoindex whose `sql` is
   NULL; the version that reads `PRAGMA index_list` starts by requiring at least twelve targets. A pattern
   that stops matching is the same defect as a floor that disappears.
3. **A guard has to be able to fail for the input it guards.** A check that runs after a statement which
   cannot half-succeed, or that compares a value to a recomputation of itself, reports safety it never
   tested. Migration 26 rebuilds `sales` and then throws if the row count moved, but the copy above it is
   a plain `INSERT INTO sales_new ... SELECT`: a statement that either copies every row or aborts the
   transaction. The count can never be what catches a loss, and the guard reads as protection it does not
   provide. The check that can fail is the one worth writing: name the input that makes it red, and if no
   input can, delete it or replace it with the constraint that can.
4. **A count that reports what a migration did must count what changed.** `changes` from an `UPDATE`
   counts rows the statement touched, and SQLite counts a write of identical values as a change. So
   `reconciled += update.run(...).changes` in migration 26's duplicate-handover reconciliation reported
   "1 existing sale row(s) reconciled" about a row that already held the latest handover and did not
   move, and "2" for two listings where one row changed. That is the §2.3 disease one level up: the
   number is computed, it is true of the statement, and it is false about the database, and it is printed
   in the note an operator reads instead of the rows. The fix belongs in the statement, not in the
   caller: make the `UPDATE` match only a row that differs, so `changes` is the number of rows that
   actually moved. That is what the reconciliation's `fixRow` does now, with an `IS NOT` comparison on
   each of the four columns it writes, and the note reports 1 where it used to report 2. A count
   assembled in the caller from statements that cannot tell the two cases apart is a count nobody can
   check.
5. **A refusal must name the row it refused.** An upgrade that stops on one bad row and prints
   `CHECK constraint failed: (price_minor IS NULL) = (price_source = 'unrecorded')` leaves an operator
   with a database held at the previous version, no table, no id and no value. Measured: an offer whose
   `amount` held non-numeric text made migration 26's reconciliation bind a NULL price and abort at
   version 25 with that message and nothing else, and the money trigger had already set `amount_minor` to
   0 for the same row, so the schema check had nothing to report about it first. The rule is not that bad
   data must be tolerated; it is that a refusal has to carry the identity of what it refused: the table,
   the row, the column and the value, in the message, before the write is attempted rather than after the
   database refuses it. The reconciliation now throws `listing 1: its latest confirmed handover (offer 3)
   has a non-numeric amount "abc" - the sale row cannot be reconciled until that offer is fixed`, which is
   the shape this rule asks for. An error that says what went wrong but not where turns a fix into a
   search, and the search happens on the one database nobody can look at twice.
6. **A test that walks a path must read the surface that shows the money, not only the counter beside
   it.** Three defects in one day have the same shape: the code computed the value, a surface dropped it,
   and the test that walked the path asserted something adjacent and passed. The symbolic-handover test
   drove the seller's `/sold` with a buyer and the buyer's confirmation, then read `deals_completed` on
   both sides; it never read the seller's revenue, so a sale whose price sat in `offers` was reported as
   unknown and the test was green. The seller's stats screen answered 200 with every field its panel
   reads and drew none of the money for a seller with no listings, because an early return on an empty
   listing list took the tab down with it; no test opened that screen for a seller in that state. The
   count of sales with no recorded price was a `title=` on a card drawn exactly like every other one, so
   the number was right and its meaning was unreachable on a phone, and the assertion read the number.
   The failure this prevents is precise: a test that asserts the counter beside the money passes while the
   money is lost. The rule is not "assert more", it is "assert where the person looks": the same field,
   read from the surface that displays it, in the state that is hardest to reach - the seller with no ads,
   the sale with no price, the phone with no hover.
