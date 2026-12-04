import { jest } from '@jest/globals';
import {
  RETIRED_SPECIALIZATION_TYPE, retireActorSpecializations, retireSpecializationsPlan, retireTokenSpecializations, retireWorldSpecializations,
  specializationEntries,
} from './retire-specializations.mjs';

const spec = (id, name, skill, extra = {}) => ({ _id: id, name, type: 'specialization', system: { skill, shift: 'd6', isSpecialized: true, ...extra } });
const perk = id => ({ _id: id, name: 'Perk', type: 'perk', system: {} });

/** A document stand-in whose writes land in its own _source, as Foundry's do. */
function makeDoc(name, source) {
  const doc = {
    name, _source: source,
    update: jest.fn(async data => {
      for (const [path, value] of Object.entries(data)) {
        const keys = path.split('.').slice(1);
        const last = keys.pop();
        keys.reduce((node, key) => (node[key] ??= {}), source.system)[last] = value;
      }
    }),
    deleteEmbeddedDocuments: jest.fn(async (type, ids) => {
      source.items = source.items.filter(item => !ids.includes(item._id));
    }),
  };
  return doc;
}

describe('old Specialization items become Skill data', () => {
  test('the retired type', () => {
    expect(RETIRED_SPECIALIZATION_TYPE).toBe('specialization');
  });

  test('each becomes an entry under its Skill, keyed by its name, keeping shift and the Specialized box', () => {
    const update = specializationEntries([spec('s1', 'Sniper Rifle', 'targeting'), spec('s2', 'Chemistry', 'science', { isSpecialized: false })],
      { targeting: {}, science: { specializations: {} } });
    expect(update).toEqual({
      'system.skills.targeting.specializations.sniperRifle': { name: 'Sniper Rifle', shift: 'd6', isSpecialized: true, edge: false, shiftUp: 0, shiftDown: 0, snag: false, granted: false },
      'system.skills.science.specializations.chemistry': { name: 'Chemistry', shift: 'd6', isSpecialized: false, edge: false, shiftUp: 0, shiftDown: 0, snag: false, granted: false },
    });
  });

  test('one the Skill already has (by name) is not added twice; a different name that slugs the same gets its own key', () => {
    const skills = { science: { specializations: { chemistry: { name: 'Chemistry' } } } };
    expect(specializationEntries([spec('s1', 'chemistry ', 'science')], skills)).toEqual({});
    expect(Object.keys(specializationEntries([spec('s1', 'Chem-istry', 'science')], skills))).toEqual(['system.skills.science.specializations.chemIstry']);
    const twice = specializationEntries([spec('s1', 'Bio Logy', 'science'), spec('s2', 'Bio-Logy', 'science')], skills);
    expect(Object.keys(twice)).toEqual(['system.skills.science.specializations.bioLogy', 'system.skills.science.specializations.bioLogy2']);
  });

  test('no skill, an unknown skill or no name: only deleted', () => {
    expect(specializationEntries([spec('s1', 'X', undefined), spec('s2', 'Y', 'nope'), spec('s3', ' ', 'science')], { science: {} })).toEqual({});
    expect(retireSpecializationsPlan({ system: { skills: {} }, items: [spec('s1', 'X', 'nope'), perk('p1')] })).toEqual({ update: {}, ids: ['s1'] });
    expect(retireSpecializationsPlan({ system: {}, items: [perk('p1')] })).toBeNull();
    expect(retireSpecializationsPlan(null)).toBeNull();
  });

  test('an actor: the entry is written, then the item deleted; a second run finds nothing', async () => {
    const actor = makeDoc('Duke', { system: { skills: { targeting: {} } }, items: [spec('s1', 'Sniper Rifle', 'targeting'), perk('p1')] });
    expect(await retireActorSpecializations(actor)).toBe(1);
    expect(actor._source.system.skills.targeting.specializations.sniperRifle.name).toBe('Sniper Rifle');
    expect(actor._source.items.map(item => item._id)).toEqual(['p1']);
    expect(await retireActorSpecializations(actor)).toBe(0);
  });

  test('a write that throws after landing still counts (an unlinked token rebuild failing)', async () => {
    const actor = makeDoc('Duke', { system: { skills: { targeting: {} } }, items: [spec('s1', 'Sniper Rifle', 'targeting')] });
    const write = actor.update;
    actor.update = jest.fn(async data => {
      await write(data); throw new Error('rebuild');
    });
    expect(await retireActorSpecializations(actor)).toBe(1);
    expect(actor._source.items).toEqual([]);
  });

  test("an unlinked token: its delta's own items, checked against its Skills as they read now", async () => {
    const delta = makeDoc('delta', { system: {}, items: [spec('s1', 'Chemistry', 'science'), spec('s2', 'Physics', 'science')] });
    const token = { delta, baseActor: { _source: { system: { skills: { science: { specializations: { chemistry: { name: 'Chemistry' } } } } } } } };
    expect(await retireTokenSpecializations(token)).toBe(2);
    expect(delta.update).toHaveBeenCalledWith({ 'system.skills.science.specializations.physics': expect.objectContaining({ name: 'Physics' }) });
    expect(delta._source.items).toEqual([]);
    expect(await retireTokenSpecializations({ delta: makeDoc('d', { system: {}, items: [] }) })).toBe(0);
  });
});

describe('retireWorldSpecializations', () => {
  let saved;
  beforeEach(() => {
    saved = { game: global.game, ui: global.ui, Item: global.Item };
    global.ui = { notifications: { info: jest.fn() } };
    global.Item = { deleteDocuments: jest.fn(async () => []) };
  });

  afterEach(() => {
    Object.assign(global, saved);
  });

  test('tokens, actors, the Items directory and essence20 world/module compendiums; other systems are left alone', async () => {
    const actor = makeDoc('Duke', { system: { skills: { targeting: {} } }, items: [spec('s1', 'Sniper Rifle', 'targeting')] });
    const delta = makeDoc('delta', { system: {}, items: [spec('t1', 'Physics', 'science')] });
    const token = { actorLink: false, delta, baseActor: { _source: { system: { skills: { science: {} } } } }, actor: { name: 'Token' } };
    const packActor = makeDoc('Pack Duke', { system: { skills: { science: {} } }, items: [spec('k1', 'Chemistry', 'science')] });
    const itemPack = {
      metadata: { packageType: 'world', system: 'essence20' }, documentName: 'Item', collection: 'world.items', locked: true,
      getIndex: async () => [{ _id: 'i1', type: 'specialization' }, { _id: 'i2', type: 'perk' }], configure: jest.fn(async () => {}),
    };
    const actorPack = {
      metadata: { packageType: 'module', system: 'essence20' }, documentName: 'Actor', collection: 'mod.actors', locked: false,
      getIndex: async () => [{ _id: 'a1', items: [{ type: 'specialization' }] }, { _id: 'a2', items: [] }], getDocument: async () => packActor, configure: jest.fn(),
    };
    const otherPack = { metadata: { packageType: 'world', system: 'dnd5e' }, documentName: 'Item', getIndex: jest.fn() };
    global.game = {
      scenes: [{ tokens: [token, { actorLink: true }] }], actors: [actor], packs: [itemPack, actorPack, otherPack],
      data: { items: [{ _id: 'l1', type: 'specialization' }, { _id: 'l2', type: 'perk' }] }, i18n: { format: key => key },
    };

    const tally = await retireWorldSpecializations();
    expect(tally).toEqual({ actors: 3, specializations: 3, items: 2, failed: 0 });
    expect(Item.deleteDocuments).toHaveBeenCalledWith(['l1']);
    expect(Item.deleteDocuments).toHaveBeenCalledWith(['i1'], { pack: 'world.items' });
    expect(itemPack.configure.mock.calls).toEqual([[{ locked: false }], [{ locked: true }]]);
    expect(otherPack.getIndex).not.toHaveBeenCalled();
    expect(packActor._source.system.skills.science.specializations.chemistry.name).toBe('Chemistry');
    expect(ui.notifications.info).toHaveBeenCalled();
  });

  test('one failure is counted and the rest go on; nothing to do posts nothing', async () => {
    const broken = { name: 'Broken', _source: { system: { skills: { science: {} } }, items: [spec('s1', 'X', 'science')] }, update: async () => {
      throw new Error('no');
    } };
    global.game = { scenes: [], actors: [broken], packs: [], data: { items: [] }, i18n: { format: key => key } };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await retireWorldSpecializations()).toEqual({ actors: 0, specializations: 0, items: 0, failed: 1 });
    expect(ui.notifications.info).not.toHaveBeenCalled();
    console.error.mockRestore();
  });
});
