import {
  CONFIRM_PREFIX,
  DISMISS_PREFIX,
  KEEP_PREFIX,
  REMOVE_PREFIX,
  RIGHT_PREFIX,
  STATUS_PREFIX,
  STOCK_PREFIX,
} from './buttonIds';

/** customId prefix to handler route; the route union is read from this table. */
const BUTTON_PREFIXES = [
  ['report:', 'report'],
  ['report-reason:', 'report-reason'],
  [RIGHT_PREFIX, 'right'],
  [CONFIRM_PREFIX, 'admin-confirm'],
  [DISMISS_PREFIX, 'admin-dismiss'],
  ['catalog-save:', 'catalog'],
  ['catalog-cancel:', 'catalog'],
  [REMOVE_PREFIX, 'catalog-remove'],
  [KEEP_PREFIX, 'catalog-remove'],
  // The /stock paging buttons; handleStockButton validates the rest of the id.
  [STOCK_PREFIX, 'stock'],
  // The /missing status paging buttons; handleStatusButton validates the rest of the id.
  [STATUS_PREFIX, 'missing-status'],
] as const;

/** Which handler a button belongs to, by its customId prefix. */
export type ButtonRoute = (typeof BUTTON_PREFIXES)[number][1];

export function buttonRoute(customId: string): ButtonRoute | null {
  for (const [prefix, route] of BUTTON_PREFIXES) {
    if (customId.startsWith(prefix)) return route;
  }
  return null;
}

/** One handler per route; each already holds the interaction it answers. */
export type ButtonHandlers = Record<ButtonRoute, () => Promise<void>>;

/** Run the handler of `customId`'s route; false (nothing run) for a button of no route. */
export async function dispatchButton(customId: string, handlers: ButtonHandlers): Promise<boolean> {
  const route = buttonRoute(customId);
  if (route === null) return false;
  await handlers[route]();
  return true;
}

export function isReportModal(customId: string): boolean {
  return customId.startsWith('report-modal:');
}
