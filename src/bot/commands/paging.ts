import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';

/** A paging button's custom id carries at most this many digits of the page. */
export const MAX_PAGE_DIGITS = 4;

/** Whether `page` fits a paging button's custom id: a whole number from 1 to 9999. */
export function fitsButtonPage(page: number): boolean {
  return Number.isInteger(page) && page >= 1 && page < 10 ** MAX_PAGE_DIGITS;
}

/**
 * The ◀ ▶ row of a paged reply (`/stock`, `/missing status`); `idFor` builds the custom id that
 * opens a page. At the ends the disabled button keeps a distinct id: Discord rejects duplicate
 * custom ids.
 */
export function pagingRow(
  idFor: (page: number) => string,
  page: number,
  pages: number
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(idFor(Math.max(1, page - 1)))
      .setLabel('◀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 1),
    new ButtonBuilder()
      .setCustomId(idFor(Math.min(pages, page + 1)))
      .setLabel('▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === pages)
  );
}
