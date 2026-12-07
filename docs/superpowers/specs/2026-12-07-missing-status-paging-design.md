# `/missing status` paging

## Why

`/missing status` fills one 2000-character message with whole rows and counts the rest as
"… and N more cards". With 61 missing Turbo Attax cards only 23 rows showed; the rest were
unreachable.

## Goals

- Every missing card reachable, 10 cards per page, ◀ ▶ buttons like `/stock`.
- Each page keeps the head (count, last check, shop lines), its own legend and its own link embed.

## Non-goals

- No change to cell contents, markers or link lines.
- No page-jump or filter options.

## Approaches

1. **Fixed 10 rows per page** (picked by the user): simple, predictable page boundaries.
2. Greedy fill up to 2000 characters per page: fewer pages, but page sizes vary and differ
   with the data; dropped in favour of 1.
3. Keep the single message and only shorten rows: does not reach 61+ cards.

## Design

- `PAGE_SIZE = 10` rows. The title line gets ` · page x/y` when there is more than one page.
- Column widths are computed over all cards, so columns do not jump between pages.
- `[n]` references restart at `[1]` on each page; the embed lists that page's links only; the
  legend covers that page's markers only.
- Buttons: custom id `missing-status:<collection>:<page>`, built and parsed in `missingStatus.ts`
  (exact match: a registered collection, page 1-9999). Routed in `interactions/router.ts`; a click
  re-reads the data and updates the message in place (`interaction.update`). An unknown id is
  refused with an ephemeral note. At the ends the disabled button keeps a distinct id.
- A page past the end (the list shrank) shows the last page. One page: no buttons.
- Safety: the existing whole-row cut stays per page (a page over 2000 characters drops rows,
  says "… and K more cards did not fit on this page" and logs a warning); with 10 rows it is not
  reached in practice. The page size is a parameter of `buildStatusReply` (default `PAGE_SIZE`)
  so tests can reach that cut.

## Left to the builder

Test layout, helper names.
