// A repair has exactly the parent's SDK inputs. Any loss, including a
// changed link or missing witness, is a compiler/graph integrity failure.
// Evidence invalidation and explicit supersession belong to a new baseline.
import assert from "node:assert/strict";
import { qualityOf } from "../lib/knowledge-quality.mjs";

export function assertPreserved(before, after) {
  for (const kind of ["grammar", "recipes", "sources", "concepts"]) {
    const index = new Map(after[kind].map(item => [item.id, item]));
    for (const item of before[kind]) {
      const next = index.get(item.id);
      assert(next, "Lost verified " + kind + " " + item.id);
      if (kind !== "concepts") assert.deepEqual(next, item, "Changed verified " + kind + " " + item.id);
      else {
        assert.deepEqual(next.symbolIds, item.symbolIds, "Changed primary identity");
        for (const key of ["evidence", "relatedSymbolIds", "relatedConceptIds", "ruleIds", "recipeIds"])
          assert(item[key].every(id => next[key].includes(id)), "Lost verified " + key + " for " + item.id);
      }
    }
  }
  const prior = qualityOf(before);
  assert(qualityOf(after).gaps.every(gap => prior.gaps.includes(gap)), "Essential coverage regression");
}
