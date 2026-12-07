# `/missing status` paging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/missing status` shows 10 cards per page with ◀ ▶ buttons, like `/stock`.

**Architecture:** `buildStatusReply` gains a `page` input and returns `components`; it slices
the already-built table rows (widths over all cards) to the page and renumbers links per page.
A new `missing-status:` button route re-reads and updates the message in place.

**Tech Stack:** Bun, TypeScript, discord.js, bun:test.

**Spec:** `docs/superpowers/specs/2026-12-07-missing-status-paging-design.md`

## Global Constraints

- `PAGE_SIZE = 10`.
- Custom id `missing-status:<collection>:<page>`, page 1-9999, collection from `COLLECTION_IDS`.
- Title `Your missing cards (N) · page x/y · last check …` only when pages > 1.
- All tasks via `./bin/mise run <task>`; commits `git commit -s`, Conventional Commits, scope `commands`.

## Review Focus

- List shrank between pages (button for page 4, now 2 pages): shows last page, no error.
- Exactly 10 / 11 cards: 1 page without buttons / 2 pages with buttons.
- Link refs restart at `[1]` on page 2; embed holds only page 2's links.
- Column widths equal on every page (a wide cell on page 2 widens page 1's column).
- Forged/old custom id (`missing-status:nope:1`, `missing-status:lego-minecraft-3:0`): refused, nothing read.

---

### Task 1: Paged reply in `missingStatus.ts`

**Files:**

- Modify: `src/bot/commands/missingStatus.ts`
- Test: `src/bot/commands/missingStatus.test.ts`

**Interfaces:**

- Produces: `StatusInput.page?: number` (default 1); `StatusReply.components: ActionRowBuilder<ButtonBuilder>[]`;
  `PAGE_SIZE = 10`; `statusCustomId({ collection, page }): string` (throws RangeError outside 1-9999);
  `parseStatusCustomId(id: string): { collection: CollectionId; page: number } | null`.

- [ ] **Step 1: Failing tests** in `missingStatus.test.ts`, new `describe('paging')`:
  - 10 cards → no `page` in content, `components` empty.
  - 11 cards → page 1 has 10 rows, title contains `· page 1/2`, two buttons: ◀ disabled, ▶ id `missing-status:<collection>:2`.
  - page 2 of 11 → one row (11th card), `[1]` is its first link, embed has only its links, ▶ disabled, ◀ id `…:1`.
  - page 99 of 11 cards → shows page 2.
  - a wide cell only on card 11 → header line identical on page 1 and 2.
  - legend on page 1 names only markers of page 1's rows.
  - `statusCustomId`/`parseStatusCustomId` round trip; parse refuses `missing-status:nope:1`, `…:0`, `…:10000`, `…:1:x`; `statusCustomId` throws for page 0.
  - Existing overflow tests ("long table keeps whole rows…", "exactly 2000…", "legend… overflow cut") keep working within one page (adapt inputs to ≤ 10 cards with long content if needed).
- [ ] **Step 2:** `./bin/mise run test src/bot/commands/missingStatus.test.ts` → new tests FAIL.
- [ ] **Step 3: Implement.** `buildTable` numbers links per page: build rows for all cards to get widths, then number links only for the page's rows (renumber from 1). Head title gets ` · page x/y` when pages > 1. Keep the existing whole-row cut loop over the page's rows as safety. Paging row copied from `stockPage.ts` `pagingRow` (distinct ids at the ends). Empty list unchanged (no components).
- [ ] **Step 4:** test file passes; `./bin/mise run typecheck`.
- [ ] **Step 5:** commit `feat(commands): page /missing status 10 cards at a time`.

### Task 2: Button route and handler

**Files:**

- Modify: `src/bot/commands/missing.ts`, `src/bot/interactions/router.ts`, `src/bot/bot.ts`
- Test: `src/bot/commands/missing.test.ts`, `src/bot/interactions/router.test.ts`

**Interfaces:**

- Consumes: Task 1's `parseStatusCustomId`, `StatusReply.components`, `StatusInput.page`.
- Produces: `handleStatusButton(interaction: ButtonInteraction, ctx: MissingContext): Promise<void>`; route `'missing-status'`.

- [ ] **Step 1: Failing tests:**
  - router: `missing-status:lego-minecraft-3:2` → `'missing-status'`; `missing-statusx` → null.
  - missing: `/missing status` with 11 cards replies with components; `handleStatusButton` with `…:2` calls `update` with page 2 content; invalid id replies ephemeral "This button is not valid or out of date; run /missing status again." and calls no `update`; a thrown read gets the status error reply.
- [ ] **Step 2:** run both test files → FAIL.
- [ ] **Step 3:** `status()` takes `page`; `execute` passes `components`; `handleStatusButton` mirrors `handleStockButton`; prefix `['missing-status:', 'missing-status']` in `BUTTON_PREFIXES`; wire in `bot.ts` handlers.
- [ ] **Step 4:** `./bin/mise run test`, `typecheck`, `lint`, `format:check` all pass.
- [ ] **Step 5:** commit `feat(commands): ◀ ▶ buttons page /missing status`.
