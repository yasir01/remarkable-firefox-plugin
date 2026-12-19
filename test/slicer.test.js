import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseCut, planPages } from "../src/lib/slicer.js";

test("chooseCut picks the lowest quiet run in the band", () => {
  //            0  1  2  3  4  5  6  7  8  9
  const rows = [9, 0, 0, 0, 9, 9, 0, 0, 0, 9];
  assert.equal(chooseCut(rows, 100, 110), 107); // run at 6..8 -> cut at 107
});

test("chooseCut falls back to the ideal cut when nothing is quiet", () => {
  assert.equal(chooseCut([9, 9, 0, 9, 9], 50, 55), 55);
});

test("planPages covers the whole image with no page over the limit", async () => {
  const busy = async (top, h) => new Array(h).fill(9);
  const starts = await planPages(2500, 1000, busy);
  assert.deepEqual(starts, [0, 1000, 2000, 2500]);
});

test("planPages cuts at gaps when there are any", async () => {
  // Every 50th row (49, 99, …) is a 4-row gap.
  const scorer = async (top, h) => Array.from({ length: h }, (_, i) => ((top + i) % 50 >= 46 ? 0 : 9));
  const starts = await planPages(2500, 1000, scorer);
  for (let i = 1; i < starts.length - 1; i++) {
    assert.ok(starts[i] - starts[i - 1] <= 1000, "page too tall");
    assert.ok(starts[i] % 50 >= 46 || starts[i] % 50 === 0, `cut ${starts[i]} not in a gap`);
  }
  assert.equal(starts.at(-1), 2500);
});
