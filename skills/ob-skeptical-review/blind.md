## The blind pair review (architect)

A model trial pair is reviewed blind, by the architect, before either leg lands. Compare the two finished builds of the same ticket.

1. `ob spinoff trial pair <ref> --diffs <dir>` writes `X.diff` and `Y.diff`. The non-scoring coordinator supplies only those diffs, sanitized Done when criteria and recorded complexity to the scorer. Never `ob spinoff show`,
   `list` or `trial report` for the pair before the verdict: they name the model.
2. Select readers on the review machine with `ob review readers --complexity <n> -q` using the recorded score. For this anonymous comparison only, use the same full configured list for both diffs. The ordinary build rule to skip a secondary reader matching the builder does not apply here. Never look up trial identities. Keep readers independent in fresh contexts and disable fallback. Run those readers (`review-leg.ts` and its read-only profiles, each leg blind to the others), each given only the two
   diff files and sanitized `## Done when` criteria. Each reader scores each leg **0 to 10** on the `## Done when` (met, with evidence),
   defects (anything wrong, stupid or overboard under [the review stance](SKILL.md#the-stance-every-line-is-wrong-until-shown-right)) and how simply it does the job. The recorded score is the readers'
   mean, rounded; a `done` mark is yes when most readers say yes. A leg that is `blocked` or `partial` scores `blocked` or `partial` (0).
3. Write the notes file, one `done` mark per `## Done when` item in order (a count that differs is refused):
   ```json
   {"X":{"done":[true,true,false],"defects":["writes the lease twice"],"notes":"..."},"Y":{"done":[true,true,true],"defects":[],"notes":"..."}}
   ```
4. `ob spinoff trial record <ref> --x <n> --y <n> --notes <file>`. The higher score wins and a tie goes to leg a.
