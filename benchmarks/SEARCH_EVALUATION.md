# Evaluate searches you actually use

The example file contains 24 authored queries and small synthetic resources/passages. It is a starting point for recording your own expectations, not a capture of live Waterloo courses or a claim about real-course accuracy.

Install the semantic model once, then run:

```sh
npm run setup:semantic
npm run evaluate:search
```

The command runs the real local embedding model, keyword/hybrid ranking, and document passage matching. It reports top-five document IDs, expected IDs, active filters, missed queries, hit@1, hit@5, recall@5, mean reciprocal rank at five (MRR@5), and false positives for queries where no answer should exist. Multiple matching pages count as one document. Optional generated catalog/outline vector bundles and browser execution are excluded; Chrome checks cover the actual extension path separately. The report is a measurement and does not exit with an error merely because a query misses.

## Use private course examples locally

Reports include the dataset SHA-256 hash, model ID, and run time. Each query's `missing` list identifies expected resources excluded by filters, excluded by query constraints, or absent from the top five. `hasDocumentText` records whether extracted text was supplied for that resource; it does not establish extraction quality. Use these clues to investigate a miss before adjusting ranking.

Copy `search-evaluation.example.json` into an ignored file such as `benchmark-results/my-courses.json`. Keep 20–30 natural queries, including:

- Exact resource names and course/assignment identifiers.
- Bare course numbers with multiple matching subjects.
- Textbook requests for differently named course notes.
- Paraphrases whose answers occur only inside a document.
- Queries with course, source, section, instructor, and recent filters.
- Plausible requests where your saved resources contain no answer.

Each resource needs a unique `id`, title, course, courseId, source, type, and its normal opening URL. Documents reference that `resourceId` and supply extracted `pages`, each with a positive `page` index and `text`. Office resources also need `documentFormat`, `documentUrl`, and the original viewer URL; their pages may specify a slide/paragraph `location`. Use physical PDF page numbers. Assign a resource's ID to a query's `relevant` array; use an empty array when no result should appear. Optional query `filters` use the app's filter fields. A top-level `history` object maps opened resource IDs to timestamps for recent-filter cases.

```sh
npm run evaluate:search -- benchmark-results/my-courses.json > benchmark-results/my-courses-report.json
```

Inference stays local with remote model loading disabled. The report includes your query text and resource IDs; keep private datasets and reports in ignored `benchmark-results/`. Do not add credentials or authenticated launch tokens to the dataset.

## Compare a search change

Save reports before and after a change using the same dataset and run:

```sh
node scripts/evaluate-search.mjs benchmark-results/my-courses.json > benchmark-results/before.json
# Make the search change, then rerun the same dataset:
node scripts/evaluate-search.mjs benchmark-results/my-courses.json > benchmark-results/after.json
npm run compare:search -- benchmark-results/before.json benchmark-results/after.json
```

The comparison lists queries whose first relevant result moved, whose relevant-result count changed, or whose no-answer behavior changed. A query can appear under both improvements and regressions when rank improves but recall falls. Exit status is 0 with no regressions, 1 when regressions exist, and 2 for incompatible reports or invalid input. Dataset hashes and query labels must match; reports generated before hashes were added need to be regenerated. Model changes are allowed so models can be compared on the same examples.

## Recorded baseline

Rechecked October 25, 2026 on v0.8.0 using the installed local model: hit@1 **14/18 (77.8%)**, hit@5 **15/18 (83.3%)**, recall@5 **80.6%**, MRR@5 **0.806**, and no-answer false positives **0/6**. The three misses listed below remain unchanged. This run covers the synthetic seed only; no live account was used. All 254 automated tests passed after adding the metrics.

The initial run finds an expected document in the top five for 15 of 18 supported queries (83.3%). Mean recall@5 is 80.6%; none of the six no-answer queries returned a result. Known misses include `math239 textbook`, `cs246 choosing a method at runtime`, and `stat230 restricting the sample space`. Keep those misses visible rather than changing labels to make the score look better.

The set is small, synthetic, and already used during implementation. Treat it as a regression aid, not held-out evidence of real-course quality. Add your own cases before tuning the model or similarity cutoff. The separate 80-query metadata benchmark remains available through `npm run check:semantic`.

## Additional relevance cases

The [relevance dataset](search-evaluation.relevance.json) contains 62 synthetic
queries over 11 resources. It pairs exact terms with plain-language descriptions
of answers buried in PDFs and PowerPoint slides. It also covers repeated lecture
titles, course and source filters, similar assignment numbers, and plausible
questions that the supplied material cannot answer.

```sh
mkdir -p benchmark-results
node scripts/evaluate-search.mjs benchmarks/search-evaluation.relevance.json > benchmark-results/search-relevance.json
```

On the original 30 queries, the December 10, 2026 MiniLM run found a relevant result first for 20 of 22
answerable queries (90.9%). Hit@5 and recall@5 were both 90.9%, and MRR@5 was
0.909. The two misses returned no results for paraphrases about bootstrap
resampling and checking whether eyewitness accounts agree. One of eight
unanswerable queries returned a result. The bootstrap slides explain resampling
but do not cover confidence intervals for the median.

Keep this dataset separate from the example so each can be compared with its
own baseline. Use separately labeled real course queries to verify whether fixes
for these cases generalize.

The expanded set appends 24 related but unsupported searches and eight
answerable searches, one per course. With the paraphrase fix, MiniLM returned
a result for 19 of 32 unsupported searches. Discounting passages that match
a topic but miss its qualifiers reduced that to 2 of 32. Both runs ranked
the correct resource first for all 30 answerable searches. The remaining
false positives concern aquaporin gene expression and series convergence.

These are development cases used to tune the heuristic. Evaluate separately
on unseen queries, especially phrases whose qualifiers use synonyms.

## CI regression check

Run `npm run setup:semantic` and `npm run check:search` to reproduce the
GitHub Actions check. The ignored search-current.json holds the latest run.
A lower first relevant rank, fewer relevant hits in the top five, or a new
false positive fails the check even if other queries improve. The job summary
lists each change with its filters and previous and current top five.

When changing labels or adding queries, run the updated dataset against the
base implementation and review the results before replacing
benchmarks/search-relevance.baseline.json. Dataset hash mismatches fail the
check so a new dataset cannot silently invalidate the comparison.

## Page accuracy and latency

Use `node scripts/evaluate-search.mjs --stress` for 40 repeated synthetic tasks across eight courses. The 320 queries include 144 page targets and 16 no-answer cases. The tasks share content and templates, so use separate real queries for generalization checks.

Add an optional one-based `page` to a query with one relevant document, for example
`{"text":"cs246 binary search","relevant":["notes"],"page":3}`.
`pageHitAt1` requires the first result to open the labeled document and page. Each row records elapsed milliseconds. The median and p95 include query embedding, retrieval and optional reranking on an in-memory dataset. They exclude model loading, indexing, Chrome messaging, debounce and rendering.

To try the experimental cross-encoder, run `node scripts/setup-reranker.mjs` once with internet access and curl, then `node scripts/evaluate-search.mjs --stress --rerank`. The experiment reorders up to 20 results locally using a pinned quantized MS MARCO MiniLM model. It stays outside the Chrome extension. Compare both runs on the same dataset hash.
