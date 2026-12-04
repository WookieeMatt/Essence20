import { jest } from '@jest/globals';
import {
  anyGeneralPerkChoices, gameLineOf, grantPerkEquipmentMap, onPerkDelete, onPerkDrop,
  setPerkAdvancesName, setRoleVatiantPerks,
} from "./perk-handler.mjs";

function makePerk(type, currentValue) {
  return {
    update: jest.fn(),
    system: { advances: { type, currentValue } },
  };
}

describe("setPerkAdvancesName", () => {
  test.each([
    ['area', 10, "10' x 10'"],
    ['damage', 3, "+3 Damage"],
    ['die', 6, "1d6"],
    ['number', 4, 4],
    ['rerolls', 2, "Reroll 2s"],
    ['upshift', 1, "↑1"],
  ])("formats the '%s' advance type", (type, currentValue, expectedFragment) => {
    const perk = makePerk(type, currentValue);
    setPerkAdvancesName(perk, "Test Perk");
    expect(perk.update).toHaveBeenCalledWith({ name: `Test Perk (${expectedFragment})` });
  });

  test("falls back to a null fragment for an unrecognized advance type", () => {
    const perk = makePerk('unknownType', 5);
    setPerkAdvancesName(perk, "Test Perk");
    expect(perk.update).toHaveBeenCalledWith({ name: "Test Perk (null)" });
  });
});

describe("setRoleVatiantPerks (Be A Hero style role-variant container Perks)", () => {
  const VARIANT_PERK_ID = "Compendium.essence20.gi_joe_crb.Item.variantPerk1";

  function makeContainerPerk(overrides = {}) {
    return {
      _id: "container1",
      uuid: "Compendium.essence20.gi_joe_crb.Item.beAHeroContainer",
      system: {
        isRoleVariant: true,
        items: {
          a: { uuid: VARIANT_PERK_ID, role: "Ranger" },
        },
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    global.fromUuid = jest.fn(async (uuid) => ({ uuid, system: { choiceType: 'none' } }));
    global.Item = {
      create: jest.fn(async (doc) => ({
        uuid: doc.uuid,
        system: doc.system,
        setFlag: jest.fn(),
        update: jest.fn(),
      })),
    };
  });

  test("stamps the granted perk's OWN uuid as its compendiumSource, not the container's", async () => {
    const containerPerk = makeContainerPerk();
    const actor = {};

    await setRoleVatiantPerks(containerPerk, { name: "Ranger" }, actor);

    expect(global.Item.create).toHaveBeenCalledTimes(1);
    const createdPerk = await global.Item.create.mock.results[0].value;
    expect(createdPerk.update).toHaveBeenCalledWith({ "_stats.compendiumSource": VARIANT_PERK_ID });
    expect(createdPerk.setFlag).toHaveBeenCalledWith('essence20', 'parentId', containerPerk._id);
  });

  test("skips a sub-perk whose own role doesn't match the actor's current Role", async () => {
    const containerPerk = makeContainerPerk();
    const actor = {};

    await setRoleVatiantPerks(containerPerk, { name: "Commando" }, actor);

    expect(global.Item.create).not.toHaveBeenCalled();
  });
});

describe("grantPerkEquipmentMap (Perks whose compendium grant map IS the mechanic)", () => {
  const HAMMER_ID = "Compendium.essence20.wtnv_citizens_guide.Item.kUdy8xJTH8mVmOb5";
  const NOTEBOOK_ID = "Compendium.essence20.wtnv_citizens_guide.Item.someGearUuid00";
  const SUB_PERK_ID = "Compendium.essence20.wtnv_citizens_guide.Item.someSubPerk0000";

  function makeActor(items = []) {
    items.some = Array.prototype.some.bind(items);
    return { items };
  }

  function makePerk(entries) {
    return { system: { items: entries } };
  }

  beforeEach(() => {
    global.Item = { create: jest.fn(async () => ({})) };
    global.fromUuid = jest.fn(async (uuid) => ({ uuid }));
  });

  // Hammer Space's own authored map, which nothing ever delivered before this.
  test("grants a weapon the map declares", async () => {
    const actor = makeActor([]);

    await grantPerkEquipmentMap(actor, makePerk({ hms1: { uuid: HAMMER_ID, type: 'weapon' } }));

    expect(global.Item.create).toHaveBeenCalledWith({ uuid: HAMMER_ID }, { parent: actor });
  });

  test("grants gear too, not just weapons", async () => {
    const actor = makeActor([]);

    await grantPerkEquipmentMap(actor, makePerk({ cn1: { uuid: NOTEBOOK_ID, type: 'gear' } }));

    expect(global.Item.create).toHaveBeenCalledWith({ uuid: NOTEBOOK_ID }, { parent: actor });
  });

  // Team Perk: In Space (Through the Shattered Grid, p.26): "you gain the Galaxy Glider Grid
  // Power" - a power-type map entry, same shape as Nanoflage's own Mimic grant
  // (grantNanoflageMimic), just authored in the map instead of hardcoded.
  test("grants a power too, not just weapons/gear", async () => {
    const actor = makeActor([]);
    const GALAXY_GLIDER_ID = "Compendium.essence20.across_the_stars.Item.tDuSm78HrB37tryx";

    await grantPerkEquipmentMap(actor, makePerk({ gP5L: { uuid: GALAXY_GLIDER_ID, type: 'power' } }));

    expect(global.Item.create).toHaveBeenCalledWith({ uuid: GALAXY_GLIDER_ID }, { parent: actor });
  });

  // Royal Griffon Defense Force (Story of the Seasons, p.131): "the griffon has a suit of armor
  // that grants +3 to Toughness" - an armor-type map entry, same shape as Battlizer Access's own
  // armor grant (grantBattlizerAccess), just authored in the map instead of hardcoded.
  test("grants an armor too, not just weapons/gear/power", async () => {
    const actor = makeActor([]);
    const GDF_ARMOR_ID = "Compendium.essence20.story_of_the_seasons.Item.oz1HkbZ9vL6oFdUY";

    await grantPerkEquipmentMap(actor, makePerk({ gdfa: { uuid: GDF_ARMOR_ID, type: 'armor' } }));

    expect(global.Item.create).toHaveBeenCalledWith({ uuid: GDF_ARMOR_ID }, { parent: actor });
  });

  // TF CRB Keen Sensors: "you also gain the Acute Sense Perk" - an unconditional grant with no
  // other path resolving it, so it's granted here exactly like a weapon/gear entry.
  test("grants a plain perk entry", async () => {
    const actor = makeActor([]);

    await grantPerkEquipmentMap(actor, makePerk({ p1: { uuid: SUB_PERK_ID, type: 'perk' } }));

    expect(global.Item.create).toHaveBeenCalledWith({ uuid: SUB_PERK_ID }, { parent: actor });
  });

  // isRoleVariant Faction Perks (e.g. Be A Hero, Be Ruthless, Cybertronian Perk) role-key each
  // entry and are already granted, one at a time, by role-handler.mjs's own addFactionPerks()
  // when a matching Role is dropped - sweeping them here too would double-grant.
  test("ignores perk entries when the Perk itself is an isRoleVariant Faction Perk", async () => {
    const actor = makeActor([]);
    const perk = makePerk({ p1: { uuid: SUB_PERK_ID, type: 'perk', role: 'Commando' } });
    perk.system.isRoleVariant = true;

    await grantPerkEquipmentMap(actor, perk);

    expect(global.Item.create).not.toHaveBeenCalled();
  });

  test("is idempotent when the actor already holds the item", async () => {
    const actor = makeActor([{ type: 'weapon', flags: { core: { sourceId: HAMMER_ID } } }]);

    await grantPerkEquipmentMap(actor, makePerk({ hms1: { uuid: HAMMER_ID, type: 'weapon' } }));

    expect(global.Item.create).not.toHaveBeenCalled();
  });

  test("no-ops for a Perk with no grant map at all", async () => {
    const actor = makeActor([]);

    await grantPerkEquipmentMap(actor, { system: {} });
    await grantPerkEquipmentMap(actor, undefined);

    expect(global.Item.create).not.toHaveBeenCalled();
  });

  // Regression guard for a bug this whole cluster shipped with: Item.create copies ONLY the parent
  // Item, but a weapon's weaponEffects are separate Items on the actor, so an integrated weapon
  // granted here used to arrive with nothing to roll. Found while granting Screech (Story of the
  // Seasons, p.131); it silently affected every weapon ever handed out this way.
  describe("a granted weapon brings its own weaponEffects with it", () => {
    const SCREECH_WEAPON_ID = "Compendium.essence20.story_of_the_seasons.Item.kvGkqTvE66u4fGhY";
    const SCREECH_EFFECT_ID = "Compendium.essence20.story_of_the_seasons.Item.JsgKy9KBBeMPIMrG";

    function makeCreated(data) {
      return {
        ...data,
        _id: 'created1',
        uuid: data.uuid,
        img: 'icon.svg',
        name: 'Screech',
        system: data.system ?? {},
        setFlag: jest.fn(),
        update: jest.fn(),
      };
    }

    // Saved and restored rather than cleared: a shared foundry global is set up for the whole
    // file elsewhere, and blanking it in afterEach broke an unrelated test that runs later.
    let savedFoundry;

    beforeEach(() => {
      savedFoundry = global.foundry;
      global.foundry = { data: { operators: { ForcedDeletion: class {} } } };
      global.fromUuid = jest.fn(async (uuid) => (uuid == SCREECH_WEAPON_ID
        ? { uuid, type: 'weapon', system: { items: { eff1: { uuid: SCREECH_EFFECT_ID, type: 'weaponEffect' } } } }
        : { uuid, type: 'weaponEffect', system: { description: '' } }));
      global.Item = { create: jest.fn(async (data) => makeCreated(data)) };
    });

    afterEach(() => {
      global.foundry = savedFoundry;
    });

    test("creates the weaponEffect alongside the weapon itself", async () => {
      const actor = makeActor([]);
      actor.system = { level: 1 };

      await grantPerkEquipmentMap(actor, makePerk({ Scr1: { uuid: SCREECH_WEAPON_ID, type: 'weapon' } }));

      expect(global.Item.create).toHaveBeenCalledWith(
        expect.objectContaining({ uuid: SCREECH_WEAPON_ID }), { parent: actor },
      );
      expect(global.Item.create).toHaveBeenCalledWith(
        expect.objectContaining({ uuid: SCREECH_EFFECT_ID }), { parent: actor },
      );
    });

    test("a gear grant copies nothing extra - only weapons/armor/shields carry attachments", async () => {
      const GEAR_ID = "Compendium.essence20.story_of_the_seasons.Item.plainGear00000";
      global.fromUuid = jest.fn(async (uuid) => ({ uuid, type: 'gear', system: {} }));
      const actor = makeActor([]);
      actor.system = { level: 1 };

      await grantPerkEquipmentMap(actor, makePerk({ g1: { uuid: GEAR_ID, type: 'gear' } }));

      expect(global.Item.create).toHaveBeenCalledTimes(1);
    });
  });
});

// (Combiner Specialization's pick / +1 Health is an 'added' Trigger rule on the Perk - rules/conv14-systems.test.js.)

describe("onPerkDrop (a plain drop - the old choice pickers are gone, docs/PERK_CHOICE_MIGRATION_PLAN.md §2.6)", () => {
  const UUID = "Compendium.essence20.gi_joe_crb.Item.F9kOLys1Iu4UOg22";

  function makeActor(items = []) {
    items.get = id => items.find(item => item._id == id);
    return { items, system: {}, update: jest.fn() };
  }

  function makePerkItem(system = {}) {
    return {
      name: 'Expertise', uuid: UUID, flags: {}, _stats: {},
      system: { isRoleVariant: false, advances: { canAdvance: false, baseValue: 1, currentValue: 0, increaseValue: 1 }, ...system },
      update: jest.fn(),
    };
  }

  beforeEach(() => {
    global.ui = { notifications: { error: jest.fn() } };
  });

  test("creates the Perk through the drop and returns it - no picker opens", async () => {
    const created = makePerkItem();
    const dropFunc = jest.fn(async () => [created]);
    expect(await onPerkDrop(makeActor(), makePerkItem(), dropFunc)).toBe(created);
    expect(dropFunc).toHaveBeenCalledTimes(1);
  });

  test("an advancing Perk starts at its base value", async () => {
    const created = makePerkItem({ advances: { canAdvance: true, baseValue: 2, currentValue: 0, increaseValue: 2, type: 'upshift' } });
    await onPerkDrop(makeActor(), makePerkItem({ advances: { canAdvance: true } }), async () => [created]);
    expect(created.update).toHaveBeenCalledWith({ "system.advances.currentValue": 2 });
  });

  test("taken again: an advancing Perk advances the copy already held; at its limit it is refused", async () => {
    const held = { _id: 'h1', type: 'perk', name: 'Expertise', flags: { core: { sourceId: UUID } }, _stats: {},
      system: { advances: { currentValue: 1, increaseValue: 1 } }, update: jest.fn() };
    const dropFunc = jest.fn();
    await onPerkDrop(makeActor([held]), makePerkItem({ advances: { canAdvance: true } }), dropFunc);
    expect(held.update).toHaveBeenCalledWith({ "system.advances.currentValue": 2 });
    expect(dropFunc).not.toHaveBeenCalled();

    expect(await onPerkDrop(makeActor([held]), makePerkItem({ selectionLimit: 1 }), dropFunc)).toBeUndefined();
    expect(ui.notifications.error).toHaveBeenCalled();
  });
});

describe("Quantasaurus Rex (A Jump Through Time, Quantum Ranger Role Perk, 4th level, p.46)", () => {
  const QUANTASAURUS_REX_ID = "Compendium.essence20.jump_through_time.Item.sn5jhTf8sJqRFhKS";

  function makePerk() {
    return {
      uuid: QUANTASAURUS_REX_ID,
      flags: { core: { sourceId: QUANTASAURUS_REX_ID } },
      _stats: { compendiumSource: QUANTASAURUS_REX_ID },
      system: { hasChoice: false, isRoleVariant: false, advances: { canAdvance: false } },
    };
  }

  test("onPerkDelete revokes system.canHaveZord", async () => {
    const actor = { update: jest.fn(), system: { level: 4 }, items: [] };
    await onPerkDelete(actor, makePerk());
    expect(actor.update).toHaveBeenCalledWith({ "system.canHaveZord": false });
  });
});

describe("Phantom Ship (Across the Stars, Phantom Ranger Role Perk, 1st level, p.62)", () => {
  const PHANTOM_SHIP_ID = "Compendium.essence20.across_the_stars.Item.OfsTu9GpONWPV88t";

  function makePerk() {
    return {
      uuid: PHANTOM_SHIP_ID,
      flags: { core: { sourceId: PHANTOM_SHIP_ID } },
      _stats: { compendiumSource: PHANTOM_SHIP_ID },
      system: { hasChoice: false, isRoleVariant: false, advances: { canAdvance: false } },
    };
  }

  test("onPerkDelete revokes system.canHaveZord", async () => {
    const actor = { update: jest.fn(), system: { level: 1 }, items: [] };
    await onPerkDelete(actor, makePerk());
    expect(actor.update).toHaveBeenCalledWith({ "system.canHaveZord": false });
  });
});

describe("Nobody Like Me - any General Perk", () => {
  const NOBODY_LIKE_ME_ID = "Compendium.essence20.pr_crb.Item.9nvRKN0A8N0EEXUl";

  describe("with compendium packs", () => {
    const originalPacks = game.packs;
    const makePack = (id, folder, entries, enabled = true) => ({
      documentName: 'Item',
      metadata: { id, label: id },
      folder: folder ? { name: folder } : null,
      enabled,
      getIndex: jest.fn(async () => entries),
    });

    beforeEach(() => {
      const packs = [
        makePack('essence20.pr_crb', 'Power Rangers', [
          { _id: 'p1', name: 'Iron Hands', type: 'perk', system: { type: 'general', source: { book: 'Power Rangers Core Rulebook' } } },
          { _id: 'p2', name: 'Morph Only', type: 'perk', system: { type: 'role' } },
          { _id: 'p3', name: 'Taken Already', type: 'perk', system: { type: 'general' } },
          { _id: 'x1', name: 'A Sword', type: 'weapon', system: {} },
        ]),
        makePack('essence20.gi_joe_crb', 'GI Joe', [
          { _id: 'g1', name: 'Iron Hands', type: 'perk', system: { type: 'general', source: { book: 'GI Joe Core Rulebook' } } },
        ]),
        makePack('essence20.hidden', 'My Little Pony', [
          { _id: 'h1', name: 'Hidden Perk', type: 'perk', system: { type: 'general' } },
        ]),
      ];
      packs.get = (id) => packs.find(pack => pack.metadata.id === id);
      global.game.packs = packs;
      // A GM has switched the My Little Pony book off (Configure Sourcebooks).
      global.game.settings.get.mockImplementation((scope, key) =>
        key === 'enabledSourcebooks' ? { 'essence20.hidden': false } : 'roll');
    });

    afterEach(() => {
      global.game.packs = originalPacks;
      global.game.settings.get.mockImplementation(() => 'roll');
    });

    test("offers every General Perk in every enabled book, and nothing already taken", async () => {
      const actor = { items: [{ _stats: { compendiumSource: 'Compendium.essence20.pr_crb.Item.p3' } }] };
      const choices = await anyGeneralPerkChoices(actor);
      expect(Object.keys(choices)).toEqual([
        'Compendium.essence20.pr_crb.Item.p1',
        'Compendium.essence20.gi_joe_crb.Item.g1',
      ]);
    });

    test("each choice carries its game line and book, since names repeat across books", async () => {
      const choices = await anyGeneralPerkChoices({ items: [] });
      expect(choices['Compendium.essence20.gi_joe_crb.Item.g1']).toMatchObject({
        label: 'Iron Hands', value: 'Compendium.essence20.gi_joe_crb.Item.g1',
        type: 'perks', group: 'GI Joe', detail: 'GI Joe Core Rulebook',
      });
    });

    test("gameLineOf reads the pack folder off a compendium uuid", () => {
      expect(gameLineOf(NOBODY_LIKE_ME_ID)).toBe('Power Rangers');
      expect(gameLineOf('Actor.a.Item.b')).toBeNull();
    });
  });
});
