// Decides where to cut a tall full-page screenshot into PDF pages. Pure, so it is unit tested.

/**
 * Picks the row to cut at: the quietest row (least change across the row, i.e. a gap between lines
 * of text) in the band just above the ideal cut. Falls back to the ideal cut when nothing is quiet.
 *
 * @param {number[]} rowScores  "busyness" per row of the band, index 0 = top of the band
 * @param {number} bandTop      absolute y of rowScores[0]
 * @param {number} ideal        absolute y of the ideal cut (bottom of the band)
 * @param {number} [quiet]      score at or below which a row counts as empty
 */
export function chooseCut(rowScores, bandTop, ideal, quiet = 2) {
  // Walk up from the bottom: prefer the lowest quiet row, so pages stay as full as possible.
  // Require a run of 3 quiet rows so a single thin gap inside a glyph isn't picked.
  let run = 0;
  for (let i = rowScores.length - 1; i >= 0; i--) {
    run = rowScores[i] <= quiet ? run + 1 : 0;
    if (run >= 3) return bandTop + i + 1; // cut in the middle of the quiet run
  }
  return ideal;
}

/**
 * Plans page cuts for an image `totalHeight` px tall, with pages `pageHeight` px tall.
 * `scoreBand(top, height)` returns row scores for that band (it reads pixels in the browser).
 * Returns the y where each page starts, plus totalHeight as the last entry.
 */
export async function planPages(totalHeight, pageHeight, scoreBand, searchFraction = 0.12) {
  const starts = [0];
  let y = 0;
  while (totalHeight - y > pageHeight) {
    const ideal = y + pageHeight;
    const band = Math.max(1, Math.floor(pageHeight * searchFraction));
    const bandTop = ideal - band;
    const scores = await scoreBand(bandTop, band);
    let cut = chooseCut(scores, bandTop, ideal);
    if (cut <= y + pageHeight / 2) cut = ideal; // never produce a nearly empty page
    starts.push(cut);
    y = cut;
  }
  starts.push(totalHeight);
  return starts;
}

/** Page sizes in PDF points (1/72 in). reMarkable 2 / Paper Pro-like portrait aspect: 1404x1872 @ 226 dpi. */
export const PAGE_SIZES = {
  remarkable: { width: 447, height: 596 },
  a4: { width: 595.28, height: 841.89 },
};
