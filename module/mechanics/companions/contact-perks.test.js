import { jest } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The book Contacts (contact-catalog.mjs), the {allegiance: true} resource the rules engine spends, and running a
 * Contact Perk's Use rules from a Summon card (contact-perk-run.mjs).
 */

global.Hooks = { on: () => {}, once: () => {}, callAll: () => {} };
jest.unstable_mockModule('./mechanics/world/gm-relay.mjs', () => ({ blockedWithoutGm: () => false, needsGmRelay: () => false, relayToGm: jest.fn() }));

await import('../../rules/plugins/index.mjs');
const { BOOK_CONTACTS, bookContact, contactPerkUuids } = await import('./contact-catalog.mjs');
const { registerResource, readResource, runSteps, stepContext } = await import('../../rules/steps.mjs');
const { validateRule } = await import('../../rules/types.mjs');
const { useAvailable } = await import('../../rules/triggers.mjs');
const { allegianceCostOf, hasContactRules, runContactPerk } = await import('./contact-perk-run.mjs');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const system = JSON.parse(readFileSync(join(ROOT, 'system.json'), 'utf8'));

/** Every pack item with this _id, read from the pack's _source folder. */
function packItem(packName, id) {
  const pack = system.packs.find(p => p.name == packName);
  if (!pack) {
    return null;
  }

  const dir = join(ROOT, pack.path, '_source');
  const file = readdirSync(dir).find(name => name.endsWith(`_${id}.json`));
  return file ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : null;
}

let nextId = 1;
function makeActor(extra = {}) {
  const actor = {
    id: `a${nextId++}`, type: 'playerCharacter', name: extra.name ?? 'Hero', isOwner: true, statuses: new Set(), flags: { essence20: {} },
    system: { level: 2, actors: {}, health: { value: 5, max: 10 }, defenses: { toughness: { total: 10, string: '10' } } },
    items: { contents: [], get: () => null, [Symbol.iterator]: () => [][Symbol.iterator]() },
    getActiveTokens: () => [],
    getFlag(scope, key) {
      return this.flags[scope]?.[key];
    },
    async setFlag(scope, key, value) {
      (this.flags[scope] ??= {})[key] = value;
    },
    async update(data) {
      for (const [key, value] of Object.entries(data)) {
        foundry.utils.setProperty(this, key, value);
      }
    },
  };
  actor.uuid = `Actor.${actor.id}`;
  return actor;
}

/** A Contact Perk, embedded on a Contact (its parent - where its Use limits are counted). */
function makePerk(rules, allegianceCost = 1, parent = makeActor({ name: 'Contact' })) {
  return {
    parent,
    id: `i${nextId++}`, name: 'Perk', type: 'perk', flags: {}, system: { rules, type: 'contact', allegianceCost },
    async update(data) {
      for (const [key, value] of Object.entries(data)) {
        foundry.utils.setProperty(this, key, value);
      }
    },
  };
}

beforeEach(() => {
  global.fromUuidSync = () => null;
  global.game = {
    combat: null, user: { id: 'u', targets: new Set(), isGM: true }, actors: { contents: [] }, settings: { get: () => 1 },
    i18n: { localize: key => key, format: key => key },
  };
  global.ChatMessage = { create: jest.fn(), getSpeaker: () => ({}) };
  global.foundry = {
    ...(global.foundry ?? {}),
    utils: {
      ...(global.foundry?.utils ?? {}),
      getProperty: (object, key) => key.split('.').reduce((o, k) => o?.[k], object),
      setProperty: (object, key, value) => {
        const keys = key.split('.');
        const last = keys.pop();
        keys.reduce((o, k) => (o[k] ??= {}), object)[last] = value;
      },
      randomID: () => `r${nextId++}`,
    },
  };
});

describe('the book Contact catalog', () => {
  test('keys are unique and every entry names a real pack, a pool and Perks', () => {
    const keys = BOOK_CONTACTS.map(entry => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of BOOK_CONTACTS) {
      expect(system.packs.some(p => p.name == entry.pack)).toBe(true);
      expect(entry.allegiance).toBeGreaterThan(0);
      expect(entry.perks.length).toBeGreaterThan(0);
    }
  });

  test('every Perk is a contact-type perk in its pack, with a cost and valid Use rules', () => {
    for (const entry of BOOK_CONTACTS) {
      for (const id of entry.perks) {
        const item = packItem(entry.pack, id);
        expect(item).not.toBeNull();
        expect(item.type).toBe('perk');
        expect(item.system.type).toBe('contact');
        expect(item.system.allegianceCost).toBeGreaterThan(0);
        expect(item.system.description).toBe('');
        expect(item.system.automation?.status).toBeTruthy();
        for (const rule of item.system.rules ?? []) {
          expect(validateRule(rule)).toEqual([]);
        }
      }
    }
  });

  test('lookups', () => {
    const entry = BOOK_CONTACTS[0];
    expect(bookContact(entry.key)).toBe(entry);
    expect(bookContact('nobody')).toBeNull();
    expect(contactPerkUuids(entry)[0]).toBe(`Compendium.essence20.${entry.pack}.Item.${entry.perks[0]}`);
    expect(contactPerkUuids(null)).toEqual([]);
    expect(bookContact('aerialbotTeam')?.storyPoint).toBe(true);
  });
});

describe('a registered resource ({allegiance: true})', () => {
  let pool;
  beforeAll(() => {
    registerResource('testPoints', {
      read: () => pool,
      change: async amount => {
        pool += amount;
      },
    });
  });

  test('read, spent and given back through the ordinary steps', async () => {
    pool = 3;
    const ctx = stepContext({ actor: makeActor(), item: makePerk([]), targets: [] });
    expect(readResource({ testPoints: true }, ctx)).toBe(3);
    expect(await runSteps([{ do: 'spend', resource: { testPoints: true }, amount: 2 }], ctx)).toBe(true);
    expect(pool).toBe(1);
    expect(await runSteps([{ do: 'spend', resource: { testPoints: true }, amount: 2 }], ctx)).toBe(false);
    expect(pool).toBe(1);
    await runSteps([{ do: 'gainResource', resource: { testPoints: true }, amount: 1 }], ctx);
    expect(pool).toBe(2);
  });
});

describe('runContactPerk', () => {
  const contact = makeActor({ name: 'Contact' });

  test('the cost comes from the rule, else the Perk, else 1', () => {
    expect(allegianceCostOf({ system: { allegianceCost: 2 } }, { cost: { allegiance: 3 } })).toBe(3);
    expect(allegianceCostOf({ system: { allegianceCost: 2 } }, { cost: { allegiance: 0 } })).toBe(0);
    expect(allegianceCostOf({ system: { allegianceCost: 2 } }, {})).toBe(2);
    expect(allegianceCostOf({ system: {} }, {})).toBe(1);
    expect(hasContactRules(makePerk([{ type: 'Use', steps: [] }]))).toBe(true);
    expect(hasContactRules(makePerk([]))).toBe(false);
  });

  test('pays after the leading picks, then runs the rest', async () => {
    const order = [];
    const perk = makePerk([{ type: 'Use', label: 'Help', steps: [{ do: 'setVar', key: 'x', value: 1, beforeCost: true }, { do: 'chat', text: 'helped' }] }], 2);
    const pay = jest.fn(async amount => {
      order.push(`pay ${amount}`); return true;
    });
    const result = await runContactPerk(perk, contact, makeActor(), { left: () => 5, pay });
    expect(pay).toHaveBeenCalledWith(2);
    expect(result).toMatchObject({ ran: true, cost: 2, label: 'Help' });
    expect(result.chat.join(' ')).toContain('helped');
  });

  test('too few Allegiance Points: nothing runs', async () => {
    const perk = makePerk([{ type: 'Use', steps: [{ do: 'chat', text: 'x' }] }], 3);
    const pay = jest.fn(async () => true);
    expect(await runContactPerk(perk, contact, makeActor(), { left: () => 2, pay })).toMatchObject({ ran: false, short: true, cost: 3 });
    expect(pay).not.toHaveBeenCalled();
  });

  test('a failed gate before the cost spends nothing; a refused payment stops it', async () => {
    const gated = makePerk([{ type: 'Use', steps: [{ do: 'require', check: ['self:level>=20'], message: 'too low', beforeCost: true }, { do: 'chat', text: 'x' }] }]);
    const pay = jest.fn(async () => true);
    const result = await runContactPerk(gated, contact, makeActor(), { left: () => 5, pay });
    expect(result).toMatchObject({ ran: false });
    expect(result.chat).toEqual(['too low']);
    expect(pay).not.toHaveBeenCalled();

    const refused = makePerk([{ type: 'Use', steps: [{ do: 'chat', text: 'x' }] }]);
    expect(await runContactPerk(refused, contact, makeActor(), { left: () => 5, pay: async () => false })).toBeNull();
  });

  test('several Uses: the picked one runs at its own cost; only affordable ones are offered', async () => {
    const perk = makePerk([
      { type: 'Use', label: 'Small', steps: [{ do: 'chat', text: 'small' }] },
      { type: 'Use', label: 'Big', cost: { allegiance: 3 }, steps: [{ do: 'chat', text: 'big' }] },
    ], 1);
    const pick = jest.fn(async (item, available) => available[available.length - 1]);
    const pay = jest.fn(async () => true);
    expect(await runContactPerk(perk, contact, makeActor(), { left: () => 5, pay, pick })).toMatchObject({ ran: true, cost: 3, label: 'Big' });
    expect(pick.mock.calls[0][1]).toHaveLength(2);
    expect(await runContactPerk(perk, contact, makeActor(), { left: () => 2, pay, pick })).toMatchObject({ cost: 1, label: 'Small' });
    expect(pick.mock.calls[1][1]).toHaveLength(1);
    expect(await runContactPerk(perk, contact, makeActor(), { left: () => 5, pay, pick: async () => null })).toBeNull();
  });

  test('a limited Perk is counted on the Contact', async () => {
    const holder = makeActor({ name: 'Limited Contact' });
    const perk = makePerk([{ type: 'Use', limit: { per: 'rest' }, steps: [{ do: 'chat', text: 'x' }] }], 1, holder);
    expect(useAvailable(perk, perk.system.rules[0], 0)).toBe(true);
    await runContactPerk(perk, holder, makeActor(), { left: () => 5, pay: async () => true });
    expect(useAvailable(perk, perk.system.rules[0], 0)).toBe(false);
    expect(await runContactPerk(perk, holder, makeActor(), { left: () => 5, pay: async () => true })).toBeNull();
  });

  test('a Perk with no Use rules does nothing', async () => {
    expect(await runContactPerk(makePerk([]), contact, makeActor(), { left: () => 5, pay: async () => true })).toBeNull();
  });
});
