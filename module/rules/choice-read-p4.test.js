import { OLD_PICKER_DEFAULTS, keepOldPicker, legacyChoiceOf, legacyPickerOf } from './choice-read.mjs';

/**
 * Perk choice P4 (docs/PERK_CHOICE_MIGRATION_PLAN.md §2.6): the old Perk / Hang-Up picker's fields left the data
 * models. Before the schema prunes them, Essence20Item.migrateData moves what an old copy held into flags
 * (keepOldPicker); legacyPickerOf / legacyChoiceOf read them back for the world migration and onPerkDelete.
 */

const perk = (system = {}, flags = {}, type = 'perk') => ({ type, flags, system });

describe('keepOldPicker', () => {
  test('a Perk\'s pick and non-default picker settings move into flags; defaults are not copied', () => {
    const source = perk({ choice: 'ground', choiceType: 'movement', hasChoice: true, numChoices: 1, choiceEssence: null, value: 10, rules: [] });
    expect(keepOldPicker(source)).toBe(source);
    expect(source.flags.essence20).toEqual({ legacyChoice: 'ground', legacyPicker: { choiceType: 'movement', hasChoice: true, value: 10 } });
  });

  test('a Hang-Up too; other types and fresh items are left as they are', () => {
    const hangUp = perk({ choice: 'fire', choiceType: 'damageType', hasChoice: true }, {}, 'hangUp');
    keepOldPicker(hangUp);
    expect(hangUp.flags.essence20).toEqual({ legacyChoice: 'fire', legacyPicker: { choiceType: 'damageType', hasChoice: true } });

    const weapon = perk({ choice: 'x', value: 3 }, {}, 'weapon');
    keepOldPicker(weapon);
    expect(weapon.flags).toEqual({});

    const fresh = perk({ rules: [] });
    keepOldPicker(fresh);
    expect(fresh.flags).toEqual({});
    expect(keepOldPicker(perk({ choice: '', ...OLD_PICKER_DEFAULTS })).flags).toEqual({});
    expect(keepOldPicker(null)).toBeNull();
    expect(keepOldPicker({ type: 'perk' })).toEqual({ type: 'perk' });
  });

  test('what flags already hold wins (a second load, or a pick made since)', () => {
    const source = perk({ choice: 'swim', choiceType: 'movement', value: 5 }, { essence20: { legacyChoice: 'ground', legacyPicker: { value: 10 } } });
    keepOldPicker(source);
    expect(source.flags.essence20).toEqual({ legacyChoice: 'ground', legacyPicker: { choiceType: 'movement', value: 10 } });
  });
});

describe('legacyPickerOf', () => {
  test('the kept flags, else raw system data, else the defaults', () => {
    expect(legacyPickerOf(perk({}, { essence20: { legacyPicker: { choiceType: 'skills', value: 2 } } })))
      .toEqual({ ...OLD_PICKER_DEFAULTS, choiceType: 'skills', value: 2 });
    expect(legacyPickerOf(perk({ choiceType: 'senses', hasChoice: true }))).toEqual({ ...OLD_PICKER_DEFAULTS, choiceType: 'senses', hasChoice: true });
    expect(legacyPickerOf(perk({ choiceType: 'senses' }, { essence20: { legacyPicker: { choiceType: 'skills' } } })).choiceType).toBe('skills');
    expect(legacyPickerOf(null)).toEqual(OLD_PICKER_DEFAULTS);
  });

  test('a document reads its _source', () => {
    const doc = { flags: {}, system: {}, _source: perk({}, { essence20: { legacyPicker: { numChoices: 3 } } }) };
    expect(legacyPickerOf(doc).numChoices).toBe(3);
  });

  test('round trip: what keepOldPicker kept reads back the same', () => {
    const old = { choice: 'athletics', choiceType: 'skills', hasChoice: true, numChoices: 2, choiceEssence: 'strength', value: 2 };
    const source = keepOldPicker(perk({ ...old }));
    // The schema then prunes the fields themselves.
    const pruned = { ...source, system: {} };
    const { choice, ...picker } = old;
    expect(legacyPickerOf(pruned)).toEqual(picker);
    expect(legacyChoiceOf(pruned)).toBe(choice);
  });
});

describe('Essence20Item.migrateData', () => {
  test('runs keepOldPicker before the base migration', async () => {
    const { Essence20Item } = await import('../documents/item.mjs');
    const Base = Object.getPrototypeOf(Essence20Item);
    const had = Object.hasOwn(Base, 'migrateData');
    const original = Base.migrateData;
    let seen = null;
    Base.migrateData = source => {
      seen = JSON.parse(JSON.stringify(source.flags));
      return source;
    };

    try {
      const source = perk({ choice: 'ground', choiceType: 'movement', value: 10 });
      expect(Essence20Item.migrateData(source)).toBe(source);
      expect(seen.essence20).toEqual({ legacyChoice: 'ground', legacyPicker: { choiceType: 'movement', value: 10 } });
    } finally {
      if (had) Base.migrateData = original;
      else delete Base.migrateData;
    }
  });
});

describe('the world migration deletes the kept flag, not a field that is gone', () => {
  test('migratePerkValue on a copy whose value is only in flags', async () => {
    const { migratePerkValue } = await import('../migration.mjs');
    const item = perk({ rules: [] }, { essence20: { legacyChoice: 'ground', legacyPicker: { choiceType: 'movement', value: 10 } } });
    const { update } = await migratePerkValue(item, { actorSystem: { movement: { ground: { bonus: 10 } } } });
    expect(update).toHaveProperty(['flags.essence20.legacyPicker.value']);
    expect(update['flags.essence20.legacyPicker.value']).not.toBe(10);
    expect(update).not.toHaveProperty(['system.value']);
  });
});
