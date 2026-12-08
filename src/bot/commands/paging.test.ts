import { describe, expect, test } from 'bun:test';
import { MAX_PAGE_DIGITS, fitsButtonPage, pagingRow } from './paging';

interface ButtonJson {
  custom_id: string;
  label: string;
  disabled?: boolean;
}
const json = (row: ReturnType<typeof pagingRow>) =>
  row.toJSON().components as unknown as ButtonJson[];
const idFor = (page: number) => `x:${page}`;

describe('fitsButtonPage', () => {
  test('a whole number from 1 to 9999 fits; anything else does not', () => {
    expect(MAX_PAGE_DIGITS).toBe(4);
    for (const page of [1, 2, 9999]) expect(fitsButtonPage(page)).toBe(true);
    for (const page of [0, -1, 1.5, 10_000, Number.NaN, Infinity]) {
      expect(fitsButtonPage(page)).toBe(false);
    }
  });
});

describe('pagingRow', () => {
  test('page 1: ◀ disabled with its own id, ▶ opens page 2', () => {
    expect(json(pagingRow(idFor, 1, 3))).toEqual([
      expect.objectContaining({ custom_id: 'x:1', label: '◀', disabled: true }),
      expect.objectContaining({ custom_id: 'x:2', label: '▶', disabled: false }),
    ]);
  });

  test('a middle page enables both', () => {
    expect(json(pagingRow(idFor, 2, 3))).toEqual([
      expect.objectContaining({ custom_id: 'x:1', disabled: false }),
      expect.objectContaining({ custom_id: 'x:3', disabled: false }),
    ]);
  });

  test('the last page: ▶ disabled, the two ids still distinct', () => {
    expect(json(pagingRow(idFor, 3, 3))).toEqual([
      expect.objectContaining({ custom_id: 'x:2', disabled: false }),
      expect.objectContaining({ custom_id: 'x:3', disabled: true }),
    ]);
  });
});
