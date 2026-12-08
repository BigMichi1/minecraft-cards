import { beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { EnabledShops } from './shopCell';
import { MessageFlags } from 'discord.js';
import type { ButtonInteraction, ChatInputCommandInteraction } from 'discord.js';
import { db, initializeDatabase } from '../database/db';
import { cards, listingCards, listings, runs, users, wantedCards } from '../database/schema/index';
import { listingManager } from '../database/listingManager';
import { userManager } from '../database/userManager';
import { runManager } from '../database/runManager';
import { cid, ids } from '../../test/cardIds';
import { setCatalogCards } from '../../test/catalog';
import { catalogManager } from '../database/catalogManager';
import logger from '../utils/logger';
import { execute as executeWith, data, handleStatusButton } from './missing';
import { UNKNOWN_COLLECTION } from './collectionOption';

type Payload = {
  content?: string;
  flags?: unknown;
  embeds?: unknown[];
  components?: { toJSON(): { components: { custom_id: string; disabled?: boolean }[] } }[];
};
let replies: Payload[] = [];
let updates: Payload[] = [];

const ALL_SHOPS: { enabledShops: EnabledShops } = {
  enabledShops: new Map([['lego-minecraft-3', ['sammel-ente', 'blue-ocean', 'ebay']]]),
};
const execute = (i: ChatInputCommandInteraction) =>
  executeWith(i, { enabledShops: new Map([['lego-minecraft-3', ['sammel-ente', 'blue-ocean']]]) });

function fakeInteraction(
  userId: string,
  sub: string,
  list?: string,
  collection: string = 'lego-minecraft-3'
) {
  return {
    user: { id: userId },
    deferred: false,
    replied: false,
    commandName: 'missing',
    isChatInputCommand: () => true,
    options: {
      getSubcommand: () => sub,
      getString: (name: string) => (name === 'collection' ? collection : (list ?? null)),
    },
    reply: async (payload: Payload) => {
      replies.push(payload);
    },
  } as unknown as ChatInputCommandInteraction;
}

const CTX = { enabledShops: new Map([['lego-minecraft-3', ['sammel-ente', 'blue-ocean']]]) } as {
  enabledShops: EnabledShops;
};

function button(userId: string, customId: string) {
  return {
    user: { id: userId },
    customId,
    deferred: false,
    replied: false,
    isChatInputCommand: () => false,
    reply: async (p: Payload) => {
      replies.push(p);
    },
    update: async (p: Payload) => {
      updates.push(p);
    },
  } as unknown as ButtonInteraction;
}

const buttonIds = (p: Payload) =>
  (p.components ?? []).flatMap((r) => r.toJSON().components.map((c) => c.custom_id));

const lastReply = () => replies[replies.length - 1]!;

describe('/missing', () => {
  beforeAll(() => {
    initializeDatabase();
  });

  beforeEach(() => {
    replies = [];
    updates = [];
    db.delete(listingCards).run();
    db.delete(listings).run();
    db.delete(runs).run();
    db.delete(wantedCards).run();
    db.delete(users).run();
    db.delete(cards).run();
    catalogManager.seedIfEmpty();
  });

  test('declares the six subcommands with max_length 6000 on list', () => {
    const json = data.toJSON();
    expect(json.options?.map((o) => o.name)).toEqual([
      'set',
      'add',
      'remove',
      'list',
      'clear',
      'status',
    ]);
    const set = json.options![0] as { options: Array<{ name: string; max_length?: number }> };
    expect(set.options[1]).toMatchObject({ name: 'list', max_length: 6000 });
  });

  test('every subcommand takes the collection first, required, one choice per collection', () => {
    const json = data.toJSON();
    for (const sub of json.options as unknown as Array<{ options: unknown[] }>) {
      expect(sub.options[0]).toMatchObject({
        name: 'collection',
        required: true,
        choices: [
          { name: 'LEGO Minecraft Serie 1', value: 'lego-minecraft-1' },
          { name: 'LEGO Minecraft Serie 2 "TNT Boom-Bastic"', value: 'lego-minecraft-2' },
          { name: 'LEGO Minecraft Serie 3 "On Fire"', value: 'lego-minecraft-3' },
          { name: 'Topps F1 Turbo Attax 2026', value: 'turbo-attax-2026' },
        ],
      });
    }
  });

  test('an unknown collection is refused and changes nothing', async () => {
    for (const sub of ['set', 'add', 'remove', 'list', 'clear', 'status']) {
      await execute(fakeInteraction('u1', sub, '12', 'lego-minecraft-9'));
      expect(lastReply()).toMatchObject({
        content: UNKNOWN_COLLECTION,
        flags: MessageFlags.Ephemeral,
      });
    }
    expect(db.select().from(users).all()).toEqual([]);
    expect(db.select().from(wantedCards).all()).toEqual([]);
  });

  test('set replies with the new list, ephemeral', async () => {
    await execute(fakeInteraction('u1', 'set', '12, 45'));
    expect(lastReply().content).toBe('Your missing cards (2): 12, 45');
    expect(lastReply().flags).toBe(MessageFlags.Ephemeral);
  });

  test('the list subcommands send no embed', async () => {
    for (const [sub, list] of [
      ['set', '12, 45'],
      ['add', '46'],
      ['remove', '12'],
      ['list', undefined],
      ['clear', undefined],
    ] as const) {
      const before = replies.length;
      await execute(fakeInteraction('u1', sub, list));
      expect(replies.length).toBe(before + 1);
      expect(lastReply().embeds).toEqual([]);
    }
  });

  test('a status reply Discord rejects (e.g. the embed) gets the status error reply', async () => {
    await execute(fakeInteraction('u1', 'set', '12'));
    runManager.record({
      startedAt: Date.now(),
      finishedAt: Date.now(),
      shops: { 'sammel-ente': { listings: 1 } },
      notified: 0,
      dmFailures: 0,
    });
    const interaction = fakeInteraction('u1', 'status');
    let calls = 0;
    (interaction as unknown as { reply: (p: (typeof replies)[number]) => Promise<void> }).reply =
      async (payload) => {
        calls++;
        if (calls === 1) throw new Error('Invalid Form Body');
        replies.push(payload);
      };
    const log = spyOn(logger, 'log').mockImplementation(() => logger);
    try {
      await execute(interaction);
    } finally {
      log.mockRestore();
    }
    expect(calls).toBe(2);
    const embed = (lastReply().embeds![0] as { toJSON(): { description?: string } }).toJSON();
    expect(embed.description).toBe('Could not load your stock status. Please try again later.');
  });

  test('add with an unknown token changes nothing and names it', async () => {
    await execute(fakeInteraction('u1', 'set', '12, 45'));
    await execute(fakeInteraction('u1', 'add', '12, 9999'));
    expect(lastReply().content).toBe('Nothing changed. Unknown or invalid: 9999');
    expect(lastReply().flags).toBe(MessageFlags.Ephemeral);
    await execute(fakeInteraction('u1', 'list'));
    expect(lastReply().content).toBe('Your missing cards (2): 12, 45');
  });

  test('add and remove update the list', async () => {
    await execute(fakeInteraction('u1', 'set', '12'));
    await execute(fakeInteraction('u1', 'add', '45, LE8'));
    expect(lastReply().content).toBe('Your missing cards (3): 12, 45, LE8');
    await execute(fakeInteraction('u1', 'remove', '12'));
    expect(lastReply().content).toBe('Your missing cards (2): 45, LE8');
  });

  test('empty or separator-only input gets the example hint', async () => {
    await execute(fakeInteraction('u1', 'set', ' , '));
    expect(lastReply().content).toBe('No card numbers found. Example: 12, 45, LE8');
    expect(lastReply().flags).toBe(MessageFlags.Ephemeral);
  });

  test('list on an empty list and clear', async () => {
    await execute(fakeInteraction('u1', 'list'));
    expect(lastReply().content).toBe('You have no missing cards on your list.');
    await execute(fakeInteraction('u1', 'set', '12'));
    await execute(fakeInteraction('u1', 'clear'));
    expect(lastReply().content).toBe('Your missing list is now empty.');
    expect(lastReply().flags).toBe(MessageFlags.Ephemeral);
    await execute(fakeInteraction('u1', 'list'));
    expect(lastReply().content).toBe('You have no missing cards on your list.');
  });

  test('a huge invalid list is truncated to fit Discord and names the remainder', async () => {
    const tokens = Array.from({ length: 1500 }, (_, i) => `bad${i}`);
    await execute(fakeInteraction('u1', 'set', tokens.join(', ')));
    const content = lastReply().content!;
    expect(content.length).toBeLessThanOrEqual(2000);
    expect(content.startsWith('Nothing changed. Unknown or invalid: ')).toBe(true);
    const m = content.match(/… and (\d+) more$/);
    expect(m).not.toBeNull();
    const shown = content
      .slice('Nothing changed. Unknown or invalid: '.length, m!.index)
      .trim()
      .split(', ');
    expect(shown.length + Number(m![1])).toBe(1500);
    expect(shown[0]).toBe('bad0');
  });

  test('duplicate invalid tokens appear once', async () => {
    await execute(fakeInteraction('u1', 'add', '9999, 9999, abc, 9999'));
    expect(lastReply().content).toBe('Nothing changed. Unknown or invalid: abc, 9999');
  });
  test('a list for a collection whose card list is not loaded yet says so', async () => {
    userManager.setList('u1', 'lego-minecraft-3', '12');
    for (const sub of ['set', 'add', 'remove']) {
      await execute(fakeInteraction('u1', sub, '1, 2', 'lego-minecraft-1'));
      // Nothing changed, in this collection or another.
      expect(userManager.getList('u1', 'lego-minecraft-1')).toEqual([]);
      expect(userManager.getList('u1', 'lego-minecraft-3')).toEqual(ids('12'));
      expect(lastReply().content).toBe(
        'The card list of LEGO Minecraft Serie 1 is not loaded yet: it comes from laststicker with the next check (/admin catalog sync loads it now).'
      );
    }
  });

  test('list and clear answer for a collection whose card list is not loaded yet', async () => {
    await execute(fakeInteraction('u1', 'list', undefined, 'lego-minecraft-1'));
    expect(lastReply().content).toBe('You have no missing cards on your list.');
    await execute(fakeInteraction('u1', 'clear', undefined, 'lego-minecraft-1'));
    expect(lastReply().content).toBe('Your missing list is now empty.');
  });

  test('a shop the collection lists but does not check is "not enabled"; one it does not list is left out', async () => {
    catalogManager.syncCollection(
      'lego-minecraft-2',
      [
        {
          cardId: cid('12'),
          name: 'X',
          kind: 'Oberwelt Karte',
          variant: 'Basis Karte',
          puzzle: false,
          pictureUrl: null,
        },
      ],
      1
    );
    userManager.setList('u1', 'lego-minecraft-2', '12');
    runManager.record({
      startedAt: 5,
      finishedAt: 6,
      shops: { 'collect-it': { listings: 235 } },
      collections: { 'lego-minecraft-2': { 'sammel-ente': { listings: 297 } } },
      notified: 0,
      dmFailures: 0,
    });
    const ctx: { enabledShops: EnabledShops } = {
      enabledShops: new Map([
        ['lego-minecraft-2', ['sammel-ente']],
        ['lego-minecraft-3', ['sammel-ente', 'collect-it']],
      ]),
    };
    await executeWith(fakeInteraction('u1', 'status', undefined, 'lego-minecraft-2'), ctx);
    expect(lastReply().content).toContain('✅ sammel-ente: 297 listings');
    expect(lastReply().content).toContain('⚪ blue-ocean: not enabled');
    // Series 2 lists no collect-it: no line, no column.
    expect(lastReply().content).not.toContain('collect-it');
  });

  test('status shows the last check and each card with its shop state, ephemeral', async () => {
    const T = 1_800_000_000_000;
    await execute(fakeInteraction('u1', 'set', '12'));
    listingManager.upsertFromRun(
      'sammel-ente',
      'lego-minecraft-3',
      [
        {
          shop: 'sammel-ente',
          url: 'https://shop-sammel-ente.de/x/MNC-03XX-BAS-0012',
          title: 'LEGO Minecraft Serie 3 | #012 Squid',
          cardIds: [cid('12')],
          cardName: 'Squid',
          imageUrl: null,
          price: { cents: 55, currency: 'EUR' },
          available: true,
          format: 'shop',
          auctionEndsAt: null,
          idConflict: false,
        },
      ],
      T
    );
    // Its picture matched (sammel-ente is compared like every shop).
    const stored = listingManager.getByUrl('https://shop-sammel-ente.de/x/MNC-03XX-BAS-0012')!;
    listingManager.setMatch(stored.id, { status: 'confirmed', similarity: 0.95, picture: null }, T);
    runManager.record({
      startedAt: T,
      finishedAt: T + 1,
      shops: { 'sammel-ente': { listings: 1 } },
      notified: 0,
      dmFailures: 0,
    });
    await execute(fakeInteraction('u1', 'status'));
    expect(lastReply().flags).toBe(MessageFlags.Ephemeral);
    expect(lastReply().content).toContain(`Your missing cards (1) · last check <t:${T / 1000}:R>`);
    expect(lastReply().content).toMatch(/\n#12 +0,55 € \[1\] +\? +n\/a +n\/a\n/);
    const embed = (lastReply().embeds![0] as { toJSON(): { description?: string } }).toJSON();
    expect(embed.description).toBe(
      '[1] [#12 · sammel-ente · 0,55 €](https://shop-sammel-ente.de/x/MNC-03XX-BAS-0012)'
    );
  });

  test('status on an empty list', async () => {
    await execute(fakeInteraction('u1', 'status'));
    expect(lastReply().content).toBe('You have no missing cards on your list.');
  });

  test('status marks a failed shop as of its older last success', async () => {
    const now = Date.now();
    const older = now - 3 * 60 * 60 * 1000;
    const newer = now - 60 * 60 * 1000;
    setCatalogCards('lego-minecraft-3', [{ cardId: cid('12'), name: 'Squid', imageUrl: null }]);
    await execute(fakeInteraction('u1', 'set', '12'));
    listingManager.upsertFromRun(
      'blue-ocean',
      'lego-minecraft-3',
      [
        {
          shop: 'blue-ocean',
          url: 'https://www.blue-ocean.de/x-tcc-12',
          title: 'On Fire 12',
          cardIds: [cid('12')],
          cardName: null,
          imageUrl: null,
          price: { cents: 90, currency: 'EUR' },
          available: true,
          format: 'shop',
          auctionEndsAt: null,
          idConflict: false,
        },
      ],
      older
    );
    const base = { notified: 0, dmFailures: 0 };
    runManager.record({
      ...base,
      startedAt: older,
      finishedAt: older + 1,
      shops: { 'sammel-ente': { listings: 1 }, 'blue-ocean': { listings: 1 } },
    });
    runManager.record({
      ...base,
      startedAt: newer,
      finishedAt: newer + 1,
      shops: { 'sammel-ente': { listings: 1 }, 'blue-ocean': { listings: 0, error: 'down' } },
    });
    await execute(fakeInteraction('u1', 'status'));
    expect(lastReply().content).toContain(`data as of <t:${Math.floor(older / 1000)}:R>`);
    expect(lastReply().content).toMatch(/\n#12 Squid +– +0,90 € \*!\[1\] +n\/a +n\/a\n/);
  });

  test('status shows a shop that is not enabled and skips its listings', async () => {
    const now = Date.now();
    await execute(fakeInteraction('u1', 'set', '12'));
    runManager.record({
      startedAt: now,
      finishedAt: now + 1,
      shops: { 'sammel-ente': { listings: 1 }, 'blue-ocean': { listings: 1 } },
      notified: 0,
      dmFailures: 0,
    });
    await execute(fakeInteraction('u1', 'status'));
    expect(lastReply().content).toContain('⚪ eBay: not enabled');
    expect(lastReply().content).toMatch(/\n#12 +– +– +n\/a +n\/a\n/);
    expect(lastReply().embeds).toEqual([]);
    await executeWith(fakeInteraction('u1', 'status'), ALL_SHOPS);
    expect(lastReply().content).toContain('⚠️ eBay: not checked');
    expect(lastReply().content).toMatch(/\n#12 +– +– +n\/a +\?\n/);
  });

  test('status that fails has its own error text and logs the subcommand', async () => {
    await execute(fakeInteraction('u1', 'set', '12'));
    const read = spyOn(runManager, 'latestReadable').mockImplementation(() => {
      throw new Error('db locked');
    });
    const log = spyOn(logger, 'log').mockImplementation(() => logger);
    try {
      await execute(fakeInteraction('u1', 'status'));
      const embed = (lastReply().embeds![0] as { toJSON(): { description?: string } }).toJSON();
      expect(embed.description).toBe('Could not load your stock status. Please try again later.');
      expect(log.mock.calls.some((c) => String(c[1]).includes('/missing status failed'))).toBe(
        true
      );
    } finally {
      read.mockRestore();
      log.mockRestore();
    }
  });

  describe('status paging', () => {
    test('a list of 11 cards replies with page 1 and ◀ ▶ buttons', async () => {
      await execute(fakeInteraction('u1', 'set', '1-11'));
      await execute(fakeInteraction('u1', 'status'));
      expect(lastReply().content!.split('\n')[0]).toStartWith('Your missing cards (11) · page 1/2');
      expect(buttonIds(lastReply())).toEqual([
        'missing-status:lego-minecraft-3:1',
        'missing-status:lego-minecraft-3:2',
      ]);
    });

    test('a list of up to 10 cards has no buttons', async () => {
      await execute(fakeInteraction('u1', 'set', '1-10'));
      await execute(fakeInteraction('u1', 'status'));
      expect(lastReply().components).toEqual([]);
    });

    test('a ▶ click updates the message in place with the next page', async () => {
      await execute(fakeInteraction('u1', 'set', '1-11'));
      await handleStatusButton(button('u1', 'missing-status:lego-minecraft-3:2'), CTX);
      expect(updates).toHaveLength(1);
      expect(updates[0]!.content!.split('\n')[0]).toStartWith('Your missing cards (11) · page 2/2');
      expect(updates[0]!.content).toMatch(/\n#11 /);
      expect(buttonIds(updates[0]!)).toEqual([
        'missing-status:lego-minecraft-3:1',
        'missing-status:lego-minecraft-3:2',
      ]);
    });

    test('a click pages the list of the user who clicks', async () => {
      await execute(fakeInteraction('u1', 'set', '1-11'));
      await execute(fakeInteraction('u2', 'set', '12'));
      await handleStatusButton(button('u2', 'missing-status:lego-minecraft-3:2'), CTX);
      expect(updates[0]!.content!.split('\n')[0]).toStartWith('Your missing cards (1)');
      expect(updates[0]!.components).toEqual([]);
    });

    test('an invalid custom id is refused without reading or updating anything', async () => {
      const read = spyOn(runManager, 'latestReadable');
      const log = spyOn(logger, 'warn').mockImplementation(() => logger);
      try {
        await handleStatusButton(button('u1', 'missing-status:lego-minecraft-9:2'), CTX);
        expect(updates).toEqual([]);
        expect(read).not.toHaveBeenCalled();
        expect(lastReply()).toEqual({
          content: 'This button is not valid; run /missing status again.',
          flags: MessageFlags.Ephemeral,
        });
        expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
          '[MISSING BUTTON] invalid custom id "missing-status:lego-minecraft-9:2"',
        ]);
      } finally {
        read.mockRestore();
        log.mockRestore();
      }
    });

    test('a click after the list was emptied clears the table, the links and the buttons', async () => {
      await execute(fakeInteraction('u1', 'set', '1-11'));
      await execute(fakeInteraction('u1', 'clear'));
      await handleStatusButton(button('u1', 'missing-status:lego-minecraft-3:2'), CTX);
      expect(updates).toEqual([
        { content: 'You have no missing cards on your list.', embeds: [], components: [] },
      ]);
    });

    test('a click opens the collection its button names', async () => {
      catalogManager.syncCollection(
        'lego-minecraft-2',
        Array.from({ length: 12 }, (_, i) => ({
          cardId: cid(String(i + 1)),
          name: `S2 card ${i + 1}`,
          kind: 'Oberwelt Karte',
          variant: 'Basis Karte',
          puzzle: false,
          pictureUrl: null,
        })),
        1
      );
      userManager.setList('u1', 'lego-minecraft-2', '1-12');
      await execute(fakeInteraction('u1', 'set', '1-11'));
      const ctx: { enabledShops: EnabledShops } = {
        enabledShops: new Map([
          ['lego-minecraft-2', ['sammel-ente']],
          ['lego-minecraft-3', ['sammel-ente', 'collect-it']],
        ]),
      };
      await handleStatusButton(button('u1', 'missing-status:lego-minecraft-2:2'), ctx);
      const page = updates[0]!;
      expect(page.content!.split('\n')[0]).toStartWith('Your missing cards (12) · page 2/2');
      expect(page.content).toContain('#12 S2 card 12');
      // Series 2 lists no collect-it: no column.
      expect(page.content).not.toContain('collect-it');
      expect(buttonIds(page)).toEqual([
        'missing-status:lego-minecraft-2:1',
        'missing-status:lego-minecraft-2:2',
      ]);
    });

    test('a rejected update gets the status error reply and logs the quoted custom id', async () => {
      const log = spyOn(logger, 'log').mockImplementation(() => logger);
      try {
        await execute(fakeInteraction('u1', 'set', '1-11'));
        const click = button('u1', 'missing-status:lego-minecraft-3:2');
        (click as unknown as { update: () => Promise<void> }).update = async () => {
          throw new Error('Unknown interaction');
        };
        await handleStatusButton(click, CTX);
        const embed = (lastReply().embeds![0] as { toJSON(): { description?: string } }).toJSON();
        expect(embed.description).toBe('Could not load your stock status. Please try again later.');
        expect(lastReply().flags).toBe(MessageFlags.Ephemeral);
        expect(
          log.mock.calls.some((c) =>
            String(c[1]).includes('[MISSING BUTTON] "missing-status:lego-minecraft-3:2" failed')
          )
        ).toBe(true);
      } finally {
        log.mockRestore();
      }
    });

    test('a click whose read fails gets the status error reply and logs', async () => {
      const read = spyOn(runManager, 'latestReadable').mockImplementation(() => {
        throw new Error('db locked');
      });
      const log = spyOn(logger, 'log').mockImplementation(() => logger);
      try {
        await handleStatusButton(button('u1', 'missing-status:lego-minecraft-3:1'), CTX);
        expect(updates).toEqual([]);
        const embed = (lastReply().embeds![0] as { toJSON(): { description?: string } }).toJSON();
        expect(embed.description).toBe('Could not load your stock status. Please try again later.');
        expect(
          log.mock.calls.some((c) => String(c[1]).includes('missing-status:lego-minecraft-3:1'))
        ).toBe(true);
      } finally {
        read.mockRestore();
        log.mockRestore();
      }
    });
  });
});
