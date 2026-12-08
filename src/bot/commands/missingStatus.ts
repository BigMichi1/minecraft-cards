import { shopsOf } from '../collections/index';
import { EmbedBuilder, type ActionRowBuilder, type ButtonBuilder } from 'discord.js';
import { COLLECTION_IDS, type CollectionId } from '../collections/ids';
import type { CardId } from '../cards/cardId';
import type { RunSummary } from '../check/runner';
import { shopEntry } from '../database/runManager';
import type { StoredListing } from '../database/listingManager';
import { LAST_SUCCESS_WINDOW_MS } from '../database/runManager';
import { formatPrice, SHOP_NAMES, validUrl } from '../notify/messages';
import type { ShopId } from '../shops/types';
import {
  heldBack,
  needsLastSuccess,
  pictureBacked,
  shopCells,
  type CellContext,
  type ListingState,
  type ShopCell,
} from './shopCell';
import { clipText, DISCORD_MESSAGE_LIMIT } from '../utils/messageLimit';
import logger from '../utils/logger';
import { STATUS_PREFIX } from '../interactions/buttonIds';
import { fitsButtonPage, MAX_PAGE_DIGITS, pagingRow } from './paging';

/**
 * Everything `/missing status` shows; gathered by the command, formatted here without reads (the
 * formatter only logs a page the 2000-character cut shortened).
 */
export interface StatusInput extends CellContext {
  /** The user's missing cards, in display order. */
  cards: CardId[];
  /**
   * Per shop, the start of its newest successful check within LAST_SUCCESS_WINDOW_MS; null when
   * there is none. Only filled for shops that failed or did not run (`needsLastSuccess`).
   */
  lastSuccess: Partial<Record<ShopId, number | null>>;
  /** Catalog names of the cards that have one. */
  names: Map<CardId, string>;
  /**
   * The page asked for, a whole number; clamped to 1..pages, so a button from before the list
   * shrank shows the last page.
   */
  page: number;
}

export { needsLastSuccess };

/**
 * What `/missing status` replies: the message text, at most one embed with the links, and the
 * ◀ ▶ row (empty when everything fits on one page).
 */
export interface StatusReply {
  content: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

/** Cards per `/missing status` page. */
export const PAGE_SIZE = 10;

/** What a paging button opens: one page of one collection's status. */
export interface StatusButton {
  readonly collection: CollectionId;
  readonly page: number;
}

/** Collection ids are slugs (checked in `collections/ids.test.ts`): no regex syntax, no `:`. */
const CUSTOM_ID = new RegExp(
  `^${STATUS_PREFIX}(${COLLECTION_IDS.join('|')}):([1-9]\\d{0,${MAX_PAGE_DIGITS - 1}})$`
);

/**
 * The custom id of a paging button: `missing-status:<collection>:<page>`. A page
 * parseStatusCustomId would refuse (not a whole number from 1 to 9999) throws, rather than build
 * a dead button.
 */
export function statusCustomId({ collection, page }: StatusButton): string {
  if (!fitsButtonPage(page)) {
    throw new RangeError(`/missing status: page ${page} does not fit a button`);
  }
  return `${STATUS_PREFIX}${collection}:${page}`;
}

/**
 * The collection and page of a paging button, or null for anything this bot did not build: the
 * custom id comes back from Discord, so it is matched exactly (a registered collection, page
 * 1-9999).
 */
export function parseStatusCustomId(customId: string): StatusButton | null {
  const match = CUSTOM_ID.exec(customId);
  if (!match) return null;
  return { collection: match[1] as CollectionId, page: Number(match[2]) };
}

/** Discord's limit for an embed description. */
export const EMBED_DESCRIPTION_LIMIT = 4096;

const EMPTY_LIST = 'You have no missing cards on your list.';
const MAX_ERROR = 100;
const WINDOW_DAYS = LAST_SUCCESS_WINDOW_MS / (24 * 60 * 60 * 1000);
/** A table row aims at this width (PC); card names are shortened to keep it. */
const ROW_WIDTH = 84;
/** The card column is never narrower than this, even with many wide shop columns. */
const MIN_CARD_WIDTH = 14;
const GAP = '  ';
const FENCE = '```';
/** The longest card label (`#id name`) a link text carries. */
const MAX_LINK_LABEL = 60;
/**
 * Cell markers, in the order they are written in a cell and in the legend. Inside the code
 * block only ASCII (plus €, – and …) keeps the columns aligned: Discord draws ⏱ and ⚠ about
 * two columns wide and most superscript digits in a proportional font. So cells carry the ASCII
 * marker and `[n]` references; the legend pairs each ASCII marker (in inline code, so `*` is not
 * italics) with its symbol.
 */
type Marker = '*' | '!' | '+';
const MARKERS: readonly { marker: Marker; legend: string }[] = [
  { marker: '*', legend: '`*` ⏱ older than the last check' },
  { marker: '!', legend: '`!` ⚠ picture unconfirmed' },
  { marker: '+', legend: '`+` bundle' },
];

/** The reference of a linked cell, the same in the cell and at the start of its link line. */
function reference(n: number): string {
  return `[${n}]`;
}

function seconds(ms: number): number {
  return Math.floor(ms / 1000);
}

/**
 * The latest check of one shop. A shop whose cells may be older than the last check (its check
 * failed or did not run) also says how old: its last success within the window, or none.
 */
function shopLine(shop: ShopId, input: StatusInput, last: RunSummary): string {
  const name = SHOP_NAMES[shop];
  if (!input.enabledShops.includes(shop)) return `⚪ ${name}: not enabled`;
  const entry = shopEntry(last, input.collection, shop);
  const state =
    entry === undefined
      ? `⚠️ ${name}: not checked`
      : entry.error !== undefined
        ? `❌ ${name}: error <t:${seconds(last.startedAt)}:R> – ${entry.error.slice(0, MAX_ERROR)}`
        : `✅ ${name}: ${entry.listings} listings`;
  if (!needsLastSuccess(last, input.collection, shop, input.enabledShops)) return state;
  // buildStatusReply checked that every shop needing it was looked up, so undefined cannot
  // occur here; only null (none in the window) is left.
  const success = input.lastSuccess[shop]!;
  return success === null
    ? `${state} · no successful check in ${WINDOW_DAYS} days`
    : `${state} · data as of <t:${seconds(success)}:R>`;
}

function headLines(input: StatusInput, page: number, pages: number): string[] {
  const count = `Your missing cards (${input.cards.length})${pages > 1 ? ` · page ${page}/${pages}` : ''}`;
  const last = input.latest.summary;
  if (!last) {
    return [
      count,
      input.latest.newerUnreadable ? '⚠️ No readable check record.' : 'No check has run yet.',
    ];
  }
  const head = [`${count} · last check <t:${seconds(last.startedAt)}:R>`];
  if (input.now - last.startedAt > LAST_SUCCESS_WINDOW_MS) {
    head.push(`⚠️ The last check is older than ${WINDOW_DAYS} days; stock may have changed.`);
  }
  if (input.latest.newerUnreadable) {
    head.push('⚠️ The latest check record could not be read; showing the one before.');
  }
  if (last.error !== undefined) {
    head.push(`❌ Last check failed: ${last.error.slice(0, MAX_ERROR)}`);
  }
  return [...head, '', ...shopsOf(input.collection).map((shop) => shopLine(shop, input, last))];
}

/** The cell text of a listing that is not in stock. */
const STATE_TEXT: Record<Exclude<ListingState, 'in_stock'>, string> = {
  sold_out: 'sold out',
  ended: 'ended',
  paused: 'paused',
  // The picture shows another card: never sent to users until the admin maps it.
  held_back: 'held back',
};

/** One table cell; `link` is set only for an in-stock cell whose listing URL is valid. */
interface Cell {
  value: string;
  markers: Set<Marker>;
  link?: { url: string; listing: StoredListing };
}

/** The `/missing status` cell of `cell`: its value, its markers, and its link when in stock. */
function cellFor(cell: ShopCell): Cell {
  const markers = new Set<Marker>();
  switch (cell.kind) {
    case 'not_enabled':
      return { value: 'n/a', markers };
    case 'unknown':
      return { value: '?', markers };
    case 'not_listed':
      return { value: '–', markers };
    case 'listed':
      break;
  }
  const l = cell.listing;
  if (cell.stale) markers.add('*');
  if (l.cardIds.length > 1) markers.add('+');
  else if (!pictureBacked(l) && !heldBack(l)) markers.add('!');
  if (cell.state !== 'in_stock') return { value: STATE_TEXT[cell.state], markers };
  const value = l.price ? formatPrice(l.price) : 'in stock';
  const url = validUrl(l.url);
  return url ? { value, markers, link: { url, listing: l } } : { value, markers };
}

/** The value, then after one space its markers and its reference if linked: `0,55 € *![3]`. */
function cellText(cell: Cell, ref: number | undefined): string {
  const marks = MARKERS.filter((m) => cell.markers.has(m.marker))
    .map((m) => m.marker)
    .join('');
  const suffix = `${marks}${ref === undefined ? '' : reference(ref)}`;
  return suffix ? `${cell.value} ${suffix}` : cell.value;
}

interface Label {
  id: string;
  full: string;
}

/** `#id name`, the name on one line and without backticks that could close the code block. */
function cardLabel(card: CardId, input: StatusInput): Label {
  const name = (input.names.get(card) ?? '').replace(/`/g, "'").replace(/\s+/g, ' ').trim();
  return { id: `#${card}`, full: name ? `#${card} ${name}` : `#${card}` };
}

/** The label cut to `width` with `…`, never into the `#id`. */
function shorten(label: Label, width: number): string {
  return clipText(label.full, Math.max(width, label.id.length + 2));
}

function escapeLinkText(text: string): string {
  return text.replace(/[[\]\\]/g, '\\$&');
}

/** A URL safe inside the `(...)` of a markdown link: parentheses and whitespace percent-encoded. */
function escapeLinkUrl(url: string): string {
  // encodeURIComponent leaves parentheses as they are.
  return url.replace(/[()\s]/g, (c) =>
    c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)
  );
}

function linkLine(ref: number, label: Label, value: string, url: string, l: StoredListing) {
  const bundle = l.cardIds.length > 1 ? ' (bundle)' : '';
  const text = `${clipText(label.full, MAX_LINK_LABEL)} · ${SHOP_NAMES[l.shop]} · ${value}${bundle}`;
  return `${reference(ref)} [${escapeLinkText(text)}](${escapeLinkUrl(url)})`;
}

interface Row {
  text: string;
  markers: Set<Marker>;
  /** The link lines of this row's numbered cells, in number order. */
  links: string[];
}

/**
 * The header row and one row per card, over every page, so columns stay put while paging: each
 * shop column is as wide as its widest cell or name on any page, and the card column as its
 * widest label on any page, up to what is left of ROW_WIDTH (at least MIN_CARD_WIDTH); longer
 * labels are shortened. Numbers start at 1 on each page of `pageSize` cards and run row by row,
 * left to right, over the linked cells only.
 */
function buildTable(input: StatusInput, pageSize: number): { header: string; rows: Row[] } {
  let ref = 0;
  const cellAt = shopCells(input);
  const built = input.cards.map((card, index) => {
    if (index % pageSize === 0) ref = 0;
    const label = cardLabel(card, input);
    const links: string[] = [];
    const markers = new Set<Marker>();
    const texts = shopsOf(input.collection).map((shop) => {
      const cell = cellFor(cellAt(card, shop));
      for (const m of cell.markers) markers.add(m);
      if (!cell.link) return cellText(cell, undefined);
      ref++;
      links.push(linkLine(ref, label, cell.value, cell.link.url, cell.link.listing));
      return cellText(cell, ref);
    });
    return { label, texts, markers, links };
  });
  const widths = shopsOf(input.collection).map((shop, i) =>
    Math.max(SHOP_NAMES[shop].length, ...built.map((b) => b.texts[i]!.length))
  );
  const shopsWidth = widths.reduce((sum, w) => sum + GAP.length + w, 0);
  const cardWidth = Math.min(
    Math.max('Card'.length, ...built.map((b) => b.label.full.length)),
    Math.max(MIN_CARD_WIDTH, ROW_WIDTH - shopsWidth)
  );
  const line = (cells: string[]) =>
    cells
      .map((text, i) => text.padEnd(i === 0 ? cardWidth : widths[i - 1]!))
      .join(GAP)
      .trimEnd();
  return {
    header: line(['Card', ...shopsOf(input.collection).map((shop) => SHOP_NAMES[shop])]),
    rows: built.map((b) => ({
      text: line([shorten(b.label, cardWidth), ...b.texts]),
      markers: b.markers,
      links: b.links,
    })),
  };
}

/** The markers that appear in `rows`, explained; null when none does. */
function legendLine(rows: Row[]): string | null {
  const present = MARKERS.filter((m) => rows.some((r) => r.markers.has(m.marker)));
  if (present.length === 0) return null;
  return `Legend: ${present.map((m) => m.legend).join(' · ')}`;
}

/** The message with the first `keep` of the page's rows; the legend covers only the rows shown. */
function render(head: string[], header: string, rows: Row[], keep: number): string {
  const kept = rows.slice(0, keep);
  const lines = [...head, ''];
  if (keep > 0) lines.push(FENCE, header, ...kept.map((r) => r.text), FENCE);
  if (keep < rows.length) {
    // These rows are on no other page: say so rather than suggest ▶ reaches them.
    lines.push(
      `… and ${rows.length - keep} more cards did not fit on this page (Discord's 2000 characters)`
    );
  }
  const legend = legendLine(kept);
  if (legend) lines.push(legend);
  return lines.join('\n');
}

/**
 * Whole link lines while they fit `limit` (an embed description); the rest counted as "… and N
 * more links". That cut is reached in practice: a line is up to about 600 characters (a URL of
 * up to 512 after `validUrl`, a label of up to MAX_LINK_LABEL), and the up to PAGE_SIZE × shops
 * numbered cells of one page (about 40) easily exceed 4096. The count alone is returned only when
 * not even the first line fits, which cannot happen at 4096 for the same reason.
 */
export function linkList(lines: string[], limit: number = EMBED_DESCRIPTION_LIMIT): string {
  const full = lines.join('\n');
  if (full.length <= limit) return full;
  for (let keep = lines.length - 1; keep > 0; keep--) {
    const cut = [...lines.slice(0, keep), `… and ${lines.length - keep} more links`].join('\n');
    if (cut.length <= limit) return cut;
  }
  return `… and ${lines.length} more links`;
}

/**
 * One `/missing status` page: the latest check per shop, then a code-block table of up to
 * `pageSize` (PAGE_SIZE in production; tests raise it to reach the character cut) missing cards
 * (rows) by the shops the collection lists (columns, `shopsOf`), a legend of the markers shown,
 * and an embed whose description links every numbered in-stock cell of the page. With more than
 * one page the title says `page x/y` and ◀ ▶ buttons page through it. As a safety net, whole
 * rows are kept while the page fits Discord's 2000 characters; the rest are named as "… and K
 * more cards did not fit on this page" after the block (they are on no other page) and logged.
 * With PAGE_SIZE rows of realistic width this is not reached. Links of rows left out are
 * dropped, and links over 4096 characters are counted as "… and N more links". There is no hard
 * cut: the head is a few lines with every error cut to MAX_ERROR (well under the limit), so at
 * worst every row of the page is counted. A page or page size that is not a whole number (or a
 * page size below 1) is a wiring error and throws.
 */
export function buildStatusReply(input: StatusInput, pageSize: number = PAGE_SIZE): StatusReply {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(`/missing status: page size ${pageSize} is not a whole number from 1`);
  }
  if (!Number.isInteger(input.page)) {
    throw new RangeError(`/missing status: page ${input.page} is not a whole number`);
  }
  if (input.cards.length === 0) return { content: EMPTY_LIST, embeds: [], components: [] };
  for (const shop of shopsOf(input.collection)) {
    if (
      needsLastSuccess(input.latest.summary, input.collection, shop, input.enabledShops) &&
      input.lastSuccess[shop] === undefined
    ) {
      // A missing lookup must not read as "no success": that is a wiring error.
      throw new Error(`/missing status: last success of ${shop} was not looked up`);
    }
  }
  const pages = Math.ceil(input.cards.length / pageSize);
  const page = Math.min(Math.max(1, input.page), pages);
  const head = headLines(input, page, pages);
  const table = buildTable(input, pageSize);
  const header = table.header;
  const rows = table.rows.slice((page - 1) * pageSize, page * pageSize);
  let keep = rows.length;
  let content = render(head, header, rows, keep);
  while (keep > 0 && content.length > DISCORD_MESSAGE_LIMIT) {
    keep--;
    content = render(head, header, rows, keep);
  }
  if (keep < rows.length) {
    logger.warn(
      `[MISSING STATUS] page ${page} of ${input.collection} cut ${rows.length - keep} rows to fit 2000 characters`
    );
  }
  const links = rows.slice(0, keep).flatMap((r) => r.links);
  const embeds = links.length > 0 ? [new EmbedBuilder().setDescription(linkList(links))] : [];
  const components =
    pages > 1
      ? [pagingRow((to) => statusCustomId({ collection: input.collection, page: to }), page, pages)]
      : [];
  return { content, embeds, components };
}
