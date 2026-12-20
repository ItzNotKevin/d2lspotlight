# Collecting real search examples

Keep a private search diary outside Git. For two weeks, log the first few
searches of each study session before reformulating them. Include misses.
The recent searches list only covers results you opened. Opening a result
does not establish that it was relevant.

Copy this header into a local spreadsheet.

    Week,Query,Filters,Expected resource alias,Answerable,Observed rank,Outcome

Example with invented data

    1,where do waves cancel,PHYS101,waves-slide-4,yes,2,found
    1,thin film interference,PHYS101,,no,,unrelated result

1. Verify the expected result against the material independently. Record ties
   and multiple acceptable resources. Mark uncertain cases for review. An
   empty result can mean the index is missing an answerable document.
2. Use aliases and omit names, IDs, grades, links, private posts and copied
   course text. Get consent before collecting another person's examples.
3. Once a week, recreate reviewed cases with invented resources and passages
   in an ignored file such as benchmark-results/real.json. Follow the schema
   in search-evaluation.relevance.json. Use an empty relevant array only when
   the corpus genuinely lacks an answer. Inspect the sanitized cases manually
   before considering any public commit.
4. Keep later weeks and closely related paraphrases together as a held-out
   set. Tune on earlier cases. Run the following on the same held-out file
   before and after changes, with separate filenames for each report.

```sh
node scripts/evaluate-search.mjs benchmark-results/real.json > benchmark-results/before.json
```

Compare with npm run compare:search -- benchmark-results/before.json
benchmark-results/after.json. Report counts alongside percentages, including
how many unsupported queries returned results. Recreated examples measure
retrieval on a proxy corpus. Check live indexing failures separately.
