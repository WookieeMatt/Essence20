import ChoicesSelector from "../apps/choices-selector.mjs";
import { createItemCopies, deleteAttachmentsForItem, setEntryAndAddItem } from "./attachment-handler.mjs";
import { getVisibleItemPacks } from "../util/compendium-browser.mjs";
import { performSpectrumShift } from "./role-handler.mjs";
import { isPrincessPerk, removeSpellcastingUpshift } from "../items/magic/princess-perks.mjs";
import { HEARTS_CALLING_ID, pickHeartsCallingOption } from "../items/resources/emotional-mastery.mjs";
import { legacyChoiceOf, legacyPickerOf } from "../rules/choice-read.mjs";
import { hasSubPerkPick } from "../rules/choice-checks.mjs";

// (Sorcery's levelTaken - set when it's added, cleared when it goes - and its Cost of Sorcery Grant are rules on the Perk:
// rules/conv17-split2.test.js.)
const ZORD_PERK_ID = "Compendium.essence20.pr_crb.Item.rCpCrfzMYPupoYNI";
const SPECTRUM_SHIFT_PERK_ID = "Compendium.essence20.pr_crb.Item.HxbEBJ3gXkTQqvxt";

// Quantasaurus Rex (A Jump Through Time, Quantum Ranger Role Perk, 4th level, p.46): the Quantum
// Controller gives command of the Zord, and piloting it means no Snags on Animal Handling or
// Driving. Same canHaveZord grant
// as ZORD_PERK_ID just above (this is textually the Quantum Ranger's own Zord Role Perk, not a
// separate Zord Feature - it grants Zord access outright, no Additional Attack Type/Upgraded Zord
// picker involved). The Snag-immunity half is the Perk's own rule.
const QUANTASAURUS_REX_ID = "Compendium.essence20.jump_through_time.Item.sn5jhTf8sJqRFhKS";

// Phantom Ship (Across the Stars, Phantom Ranger Role Perk, 1st level, p.62) - the Snag-immunity
// half is the Perk's own rule. This half is the same canHaveZord grant ZORD_PERK_ID/QUANTASAURUS_REX_ID just above already establish.
const PHANTOM_SHIP_ID = "Compendium.essence20.across_the_stars.Item.OfsTu9GpONWPV88t";

// Torozord (Through the Shattered Grid, Magna Defender Role Perk, 3rd level, p.24): "you become
// able to summon it to aid you in battle" - the Magna Defender's own equivalent of ZORD_PERK_ID's
// grant just above, never actually wired despite the compendium item existing bare since this
// book was first built.
const TOROZORD_ID = "Compendium.essence20.through_the_shattered_grid.Item.gx0xOFKcKOPyaUto";
// (Torozord Feature's Zord Feature pick is its pack item's own added rule - pickGrant notOwned to: ownZord.)

// (Duty of the Silver's Heavy / Ultra-Heavy Armor training is an added Trigger rule on the Perk - rules/conv17-split3.test.js.)

// (Grid Tap's extra Grid Science / Grid Tech pick is a ChoiceCount rule on it - rules/plugins/picks/choice-count.mjs.)

// (Change Its Stripes grants Blend In with a Grant rule; Blend In's and Silent Running's free upgrades - and Combiner
// Specialization's pick - are 'added' Trigger rules on those Perks: rules/conv14-systems.test.js.)

// (Metamorphosis swaps Colony Changeling for Metamorphosed Changeling with its own added Trigger rule - deleteItem
// keepGrants + grantPerk runPicker.)

// (The Heavy / Medium / Ultra-Heavy Armor Shells re-work the Morphed Toughness bonus from their own added / removed
// rules - refreshMorphedToughness.)

// (Basal / Intricate / Profound Nano Infusion's nanomite power picks are their pack items' own added rules - pickGrant
// from nanomite Powers of that Availability, notOwned + selectionLimit: rules/conv15-systems.test.js.)

/**
 * The game line (its compendium folder, e.g. "Power Rangers") a compendium uuid belongs to.
 * @param {String} uuid
 * @returns {?String}
 */
export function gameLineOf(uuid) {
  const packId = String(uuid ?? '').match(/^Compendium\.([^.]+\.[^.]+)\.Item\./)?.[1];
  return (packId && game.packs.get(packId)?.folder?.name) ?? null;
}

/**
 * Every General Perk in every enabled book, as choices keyed by uuid. The same books the
 * Compendium Browser shows - a GM who has switched a line off does not want its Perks offered.
 * Grouped by game line with the book alongside, since the same name is printed in more than one
 * book. Prerequisites are printed prose, so they are left to the player, as the book asks.
 * @param {Actor} actor
 * @returns {Promise<Object>}
 */
export async function anyGeneralPerkChoices(actor) {
  const taken = new Set(actor.items.map(item => item.flags?.core?.sourceId ?? item._stats?.compendiumSource ?? item?.flags?.essence20?.rulesSource));
  const choices = {};

  for (const pack of getVisibleItemPacks()) {
    const index = await pack.getIndex({ fields: ["system.type", "system.source.book"] });
    for (const entry of index) {
      if (entry.type != 'perk' || entry.system?.type != 'general') continue;

      const uuid = `Compendium.${pack.metadata.id}.Item.${entry._id}`;
      if (taken.has(uuid)) continue;

      choices[uuid] = {
        chosen: false,
        value: uuid,
        label: entry.name,
        uuid,
        type: 'perks',
        group: pack.folder?.name ?? pack.metadata.label,
        detail: entry.system?.source?.book || pack.metadata.label,
      };
    }
  }

  return choices;
}

/**
 * Grants a permanent copy of the given Item, unless the actor already has one of the same type
 * sourced from the same compendium id - the shared logic behind Beatdown/Jackhammer's "always
 * considered armed with an integrated X" weapon grants, and grantPerkEquipmentMap's own entries.
 * @param {Actor} actor
 * @param {String} itemType   The granted Item's own `type` (e.g. "weapon", "armor").
 * @param {String} itemId     A full compendium UUID for an Item of that type.
 */
async function grantIntegratedItem(actor, itemType, itemId) {
  const alreadyHasItem = actor.items.some(item =>
    item.type == itemType
    && (item.flags?.core?.sourceId == itemId || item._stats?.compendiumSource == itemId || item?.flags?.essence20?.rulesSource == itemId));
  if (alreadyHasItem) {
    return;
  }

  const newItem = await fromUuid(itemId);
  const created = await Item.create(newItem, { parent: actor });

  // A weapon's own weaponEffects (and an armor/weapon's upgrades) live as SEPARATE Items on the
  // actor, linked back through the parent's system.items map - Item.create alone copies the
  // parent and nothing else, so before this an integrated weapon granted here arrived with no
  // attack to roll at all. Found 2026-09-15 while granting Screech (Story of the Seasons, p.131);
  // it was never specific to that Perk, and silently affected every weapon this function has ever
  // handed out - Beatdown, Jackhammer, and the whole grantPerkEquipmentMap cluster (Fire Breath,
  // Hammer, Fangs, Dagger, Grappling Hook, Recording Microphone). Same two calls, in the same
  // order, that onEquipmentPackageDrop already makes for an identical grant-by-uuid.
  if (['armor', 'weapon'].includes(created.type)) {
    await createItemCopies(created.system.items, actor, 'upgrade', created);
  }

  if (['shield', 'weapon'].includes(created.type)) {
    await createItemCopies(created.system.items, actor, 'weaponEffect', created);
  }
}

/**
 * Grants a permanent copy of the given weapon Item, unless the actor already has one - the
 * shared logic behind Beatdown/Jackhammer's always-armed-with-an-integrated-weapon grants (even
 * empty-handed or with full hands).
 * @param {Actor} actor
 * @param {String} weaponId   A full compendium UUID for a weapon-type Item.
 */
export async function grantIntegratedWeapon(actor, weaponId) {
  await grantIntegratedItem(actor, 'weapon', weaponId);
}

/**
 * Grants the equipment a Perk's own compendium `system.items` map already declares.
 *
 * Added 2026-09-15 after Hammer Space turned out to have its grant fully authored in data and
 * completely unreachable in code - its authored Hammer grant simply never happened. A sweep for that shape
 * found it was not one item but a whole cluster: 9 Welcome to Night Vale Perks carry an
 * unconditional grant map of weapon/gear entries, and 6 of them have no code reference anywhere.
 * These are all the same RAW idiom - "you have access to the writing utensil contraband", "you
 * also gain access to the Fire Breath weapon" - where the map IS the mechanic.
 *
 * Deliberately generic rather than nine more hardcoded constants: the map already names exactly
 * what to grant and with which type, so reading it is both less code and more faithful than
 * restating it. Any future Perk authored this way now works with no code change at all.
 *
 * Weapon/gear/power/armor entries are always granted (through grantIntegratedItem, which also
 * brings a weapon's or armor's own attachments). Perk-type entries are granted too,
 * UNLESS this Perk is itself one of the two idioms that already resolve their own `perk` map some
 * other way, and would double-grant if this function also swept them:
 *   - Perks whose pickSubPerk rule reads the map as its option pool (Mutant Beast, Hunter's
 *     Prowess) - the rule grants exactly the ONE the player picked, not "every option".
 *   - `system.isRoleVariant` Faction Perks (e.g. Be A Hero, Be Ruthless, Cybertronian Perk): each
 *     entry is role-keyed (`role: "<Role name>"`) and already granted, one at a time, by
 *     role-handler.mjs's own addFactionPerks() when a matching Role is dropped.
 * Every other `perk` map - like TF CRB Keen Sensors, "you also gain the Acute Sense Perk" - is an
 * unconditional grant with no other path resolving it, exactly like a `weapon`/`gear` entry here.
 * @param {Actor} actor
 * @param {Item} perk   The Perk being granted.
 */
export async function grantPerkEquipmentMap(actor, perk) {
  // A pickSubPerk rule (Perk choice P2) reads the map as its option list - and then
  // every entry is an option, whatever its type: Extra Grid Power and Marked By Chaos list Grid Powers to pick ONE of,
  // Signature Weapon its weapons. Granting those outright gave the actor the whole list.
  if (hasSubPerkPick(perk)) {
    return;
  }

  const skipPerkEntries = perk?.system?.isRoleVariant;
  for (const entry of Object.values(perk?.system?.items ?? {})) {
    if (!entry?.uuid) {
      continue;
    }

    if (['weapon', 'gear', 'power', 'armor'].includes(entry.type)) {
      await grantIntegratedItem(actor, entry.type, entry.uuid);
    } else if (entry.type == 'perk' && !skipPerkEntries) {
      await grantPerkOutright(actor, entry.uuid);
    }
  }
}

/**
 * Grants a permanent copy of the given Perk Item, unless the actor already has one - the perk
 * entries of grantPerkEquipmentMap below. (Fixed "gain the X Perk" grants are Grant rules on the
 * granting item now - Change Its Stripes, Combat Lifesaver, For The Syndicate...)
 * @param {Actor} actor
 * @param {String} perkId   A full compendium UUID for a perk-type Item.
 */
export async function grantPerkOutright(actor, perkId) {
  const alreadyHasPerk = actor.items.some(item =>
    item.type == 'perk'
    && (item.flags?.core?.sourceId == perkId || item._stats?.compendiumSource == perkId || item?.flags?.essence20?.rulesSource == perkId));
  if (alreadyHasPerk) {
    return;
  }

  const perk = await fromUuid(perkId);
  await Item.create(perk, { parent: actor });
}

/**
 * Handle the dropping of a Perk onto an Actor
 * @param {Actor} actor The Actor receiving the Perk
 * @param {Perk} perk The Perk being dropped
 * @param {Function} dropFunc The function to call to complete the Power drop
 * @param {String} selection The selection from the Choices Selector App (Spectrum Shift's Role)
 * @param {String} selectionType The type of selection made there ('role' - every other pick is a rule now)
 * @param {Perk} parentPerk The Perk that the current Perk was attached to
 */
export async function onPerkDrop(actor, perk, dropFunc=null, selection=null, selectionType=null, parentPerk=null) {
  if (selectionType == 'role') {
    // Spectrum Shift: create the Perk itself as normal, then perform the actual respec.
    const perkDrop = await dropFunc();
    const newSpectrumShiftPerk = perkDrop[0];
    const newRole = await fromUuid(selection);
    await performSpectrumShift(actor, newRole);

    return newSpectrumShiftPerk;
  }

  let newPerk = null;
  let currentRole = null;

  let timesTaken = 0;

  for (let actorItem of actor.items) {
    if (actorItem.type == "role"){
      currentRole = actorItem;
    }

    // Dual-check: a copy granted through a Role's own items map gets flags.core.sourceId
    // stamped instead of _stats.compendiumSource (see attachment-handler.mjs#grantItemEntry) -
    // counting only the latter would undercount timesTaken for a Perk obtainable both ways.
    const ownerItem = actor.items.get(actorItem._id);
    const itemSourceId = ownerItem.flags.core?.sourceId ?? ownerItem._stats.compendiumSource ?? ownerItem?.flags?.essence20?.rulesSource;
    if (actorItem.type == 'perk' && itemSourceId == perk.uuid) {
      timesTaken++;
      const numberOfAdvances = actorItem.system.advances.currentValue/actorItem.system.advances.increaseValue;
      if (perk.system.selectionLimit == timesTaken || (perk.system.selectionLimit == numberOfAdvances)) {
        ui.notifications.error(game.i18n.localize('E20.PerkAlreadyTaken'));
        return;
      }

      if (perk.system.advances.canAdvance) {
        const newValue = actorItem.system.advances.currentValue + actorItem.system.advances.increaseValue;
        await actorItem.update({
          "system.advances.currentValue": newValue,
        });
        setPerkAdvancesName (actorItem, perk.name);
        return;
      }
    }
  }

  if (parentPerk) {
    newPerk = await Item.create(perk, { parent: actor });
    for (const [key, attachment] of Object.entries(parentPerk.system.items)) {
      if (perk.uuid == attachment.uuid){
        newPerk.setFlag('essence20', 'collectionId', key);
      }
    }

    newPerk.setFlag('essence20', 'parentId', parentPerk._id);
    newPerk.update({
      "_stats.compendiumSource": perk.uuid,
    });
  } else if (!dropFunc) {
    newPerk = perk;
  } else {
    const perkDrop = await dropFunc();
    newPerk = perkDrop[0];
  }

  if (newPerk?.system.isRoleVariant) {
    setRoleVatiantPerks(newPerk, currentRole, actor);
  }

  if (newPerk.system.advances.canAdvance) {
    await newPerk.update({
      "system.advances.currentValue": newPerk.system.advances.baseValue,
    });
    const originalName = newPerk.name;
    setPerkAdvancesName(newPerk, originalName);
  }

  return newPerk;
}

/**
 * One picked sub-Perk (a 'perks' choice - Grid Science, Modified Shell, Nobody Like Me...) made on the actor under its
 * parent: shared by onPerkDrop's 'perks' branch and the rules engine's pickSubPerk step
 * (rules/plugins/picks/pick-sub-perk.mjs). `selection` is one of the parent's own entry keys, or a uuid - an entry with
 * that uuid is reused, else (an any-General-Perk pick) a new entry is written onto the parent first, because it is what
 * links the child back (deleting the parent removes it - deleteAttachmentsForItem - and a child with an old-picker choice
 * of its own finds its collectionId there). The child is created with its parentId / collectionId flags; a pick of its
 * own is a rule, asked when it is created.
 * @param {Actor} actor
 * @param {Item} parent       The actor's copy of the parent Perk.
 * @param {String} selection  An entry key of `entries`, or a compendium uuid.
 * @param {Object} [entries]  The entry list the selection is read from (default: the parent's own system.items).
 * @returns {Promise<String|null>}   The child's collection key, or null when the entry couldn't be written (nothing made).
 */
export async function createSubPerk(actor, parent, selection, entries = parent?.system?.items) {
  let collectionKey = entries?.[selection]
    ? selection
    : Object.entries(entries ?? {}).find(([, entry]) => entry.uuid == selection)?.[0];
  const chosenPerk = collectionKey ? entries[collectionKey] : { uuid: selection };

  const itemToCreate = await fromUuid(chosenPerk.uuid);
  if (!itemToCreate) {
    return null;
  }

  if (!collectionKey) {
    collectionKey = await setEntryAndAddItem(itemToCreate, parent);
    if (!collectionKey) return null;
  }

  const createdPerk = await Item.create(itemToCreate, { parent: actor });
  createdPerk.setFlag('essence20', 'collectionId', collectionKey);
  createdPerk.setFlag('essence20', 'parentId', parent._id);
  createdPerk.update({
    "_stats.compendiumSource": itemToCreate.uuid,
  });

  return collectionKey;
}

/**
 * Handles setting values for specific Perks on a drop (equipment it grants, Hearts Calling, Spectrum Shift's Role pick)
 * @param {Actor} actor The Actor receiving the Perk
 * @param {Perk} perk The Perk being dropped
 * @param {Perk} _parentPerk (Unused since Perk choice P4 - kept for the positional signature.)
 * @param {Function} dropFunc The function to call to complete the Perk drop
 * @param {String} sourceUuid (Optional) The Perk's original compendium UUID. Needed when
 *   `perk` is already an Actor-embedded copy (e.g. granted via createItemCopies() during a
 *   Role/level-up grant) rather than the compendium document itself, since an embedded Item's
 *   own `.uuid` is an Actor-relative path and will never match the hardcoded compendium IDs
 *   below (SPECTRUM_SHIFT_PERK_ID etc.) on its own.
 */
export async function setPerkValues(actor, perk, _parentPerk=null, dropFunc=null, sourceUuid=null) {
  const perkUuid = sourceUuid ?? perk.uuid;

  // Equipment a Perk declares in its own compendium grant map - see grantPerkEquipmentMap.
  // Unconditional and idempotent, so it runs alongside (not instead of) the per-ID chain below.
  await grantPerkEquipmentMap(actor, perk);

  if (perkUuid == HEARTS_CALLING_ID) {
    await pickHeartsCallingOption(actor);
  } else if (perkUuid == SPECTRUM_SHIFT_PERK_ID) {
    return await _showSpectrumShiftDialog(actor, perk, dropFunc);
  }
  // (The Morphed Toughness bonus a Faction Perk gives - It's Morphin Time! and the like - is its own `added` /
  // `removed` Trigger rules now, refreshMorphedToughness; hasMorphedToughnessBonus is no longer read.)

  // A Perk's own picks (a ChoiceSet, pickSubPerk) are its rules, asked when it is created (rules/lifecycle.mjs) - the
  // old drop-time picker went in Perk choice P4.
  return await onPerkDrop(actor, perk, dropFunc, null, null);
}

/**
 * Shows the Role choice dialog for the Spectrum Shift Perk, offering every other Power
 * Rangers Role across every loaded compendium (so future sourcebooks' Roles are included).
 * Per the core rulebook (p.58), Spectrum Shift/the Advanced Ranger Spectrum is specifically a
 * Power Rangers mechanic - the PR CRB's Advanced Spectrum Role (the White Ranger); other game versions (Transformers/My
 * Little Pony/G.I. Joe) don't have an equivalent, so this only applies when the Actor's
 * current Role is itself a Power Rangers one.
 * @param {Actor} actor The Actor taking the Spectrum Shift Perk
 * @param {Perk} perk The Spectrum Shift Perk being dropped
 * @param {Function} dropFunc The function to call to complete the Perk drop
 */
async function _showSpectrumShiftDialog(actor, perk, dropFunc) {
  // .find() rather than [0]: an Actor may also have a separate additive Role (e.g. Old Hand)
  // alongside their base Role - Spectrum Shift only ever operates on the base one.
  const currentRole = actor.items.documentsByType.role.find(r => !r.system.isAdditive);
  if (!currentRole) {
    ui.notifications.error(game.i18n.localize('E20.SpectrumShiftNoRoleError'));
    return false;
  }

  if (currentRole.system.version != 'powerRangers') {
    ui.notifications.error(game.i18n.localize('E20.SpectrumShiftNotPowerRangersError'));
    return false;
  }

  const choices = {};
  for (const pack of game.packs.filter(p => p.documentName == 'Item')) {
    const index = await pack.getIndex({ fields: ['type', 'system.version', 'system.isAdditive'] });
    for (const entry of index) {
      const isOtherPowerRangersRole = entry.type == 'role'
        && entry.system?.version == 'powerRangers'
        && !entry.system?.isAdditive
        && entry.uuid != currentRole._stats.compendiumSource;

      if (isOtherPowerRangersRole) {
        choices[entry.uuid] = {
          chosen: false,
          value: entry.uuid,
          label: entry.name,
          type: 'role',
        };
      }
    }
  }

  if (!Object.entries(choices).length) {
    ui.notifications.error(game.i18n.localize('E20.NoChoicesError'));
    return false;
  }

  const prompt = game.i18n.localize("E20.SelectSpectrumShiftRole");
  const title = game.i18n.localize("E20.PerkSelect");

  await new ChoicesSelector(choices, actor, prompt, title, perk, null, dropFunc, null, null, null).render(true);
}

/**
 * Handle the deleting of a Perk on an Actor
 * @param {Actor} actor The Actor receiving the Perk
 * @param {Perk} perk The perk
 */
export async function onPerkDelete(actor, perk) {
  if (perk.flags.core?.sourceId == ZORD_PERK_ID || perk._stats.compendiumSource == ZORD_PERK_ID || perk?.flags?.essence20?.rulesSource == ZORD_PERK_ID ) {
    await actor.update ({
      "system.canHaveZord": false,
    });
  }

  if (perk.flags.core?.sourceId == QUANTASAURUS_REX_ID || perk._stats.compendiumSource == QUANTASAURUS_REX_ID || perk?.flags?.essence20?.rulesSource == QUANTASAURUS_REX_ID ) {
    await actor.update ({
      "system.canHaveZord": false,
    });
  }

  if (perk.flags.core?.sourceId == TOROZORD_ID || perk._stats.compendiumSource == TOROZORD_ID || perk?.flags?.essence20?.rulesSource == TOROZORD_ID ) {
    await actor.update ({
      "system.canHaveZord": false,
    });
  }

  if (perk.flags.core?.sourceId == PHANTOM_SHIP_ID || perk._stats.compendiumSource == PHANTOM_SHIP_ID || perk?.flags?.essence20?.rulesSource == PHANTOM_SHIP_ID ) {
    await actor.update ({
      "system.canHaveZord": false,
    });
  }

  // (A Faction Perk's Morphed Toughness bonus comes off through its own `removed` Trigger rule now.)

  if (isPrincessPerk(perk)) {
    await removeSpellcastingUpshift(actor);
  }

  let updateString = null;
  let updateValue = null;
  // The old picker's settings, kept in flags since its fields left the data model (rules/choice-read.mjs#legacyPickerOf).
  const { choiceType: selectionType, value: oldValue } = legacyPickerOf(perk);
  // The pick the old picker baked into the actor (rules/choice-read.mjs#legacyChoiceOf - never a rules choice, which
  // was never written into actor data).
  const baked = legacyChoiceOf(perk);
  // A copy the Perk choice migration has already taken the baked value off (migration.mjs#migratePerkChoices - its rules
  // give it now and go with it) has nothing left to undo.
  if (perk.flags?.essence20?.choiceMigration?.unbaked) {
    deleteAttachmentsForItem(perk, actor);
    return;
  }

  if (selectionType == 'environments') {
    updateString = "system.environments";
    updateValue = actor.system.environments;
    const index = updateValue.indexOf(baked);
    updateValue.splice(index, 1);
    actor.update({
      [updateString]: updateValue,
    });
  } else if (selectionType == 'senses') {
    updateString = `system.senses.${baked}.acute`;
    actor.update({
      [updateString]: false,
    });
  } else if (selectionType == 'movement' && !perk.flags?.essence20?.perkValueRule && baked) {
    // Only a copy dropped before 2026-10-07 wrote its value into the actor's bonus; a flagged copy's is
    // its own rule, gone with it. Taken off the stored bonus - the prepared one includes the rules'.
    const choice = baked;
    updateString = `system.movement.${choice}.bonus`;
    const stored = actor._source?.system?.movement?.[choice]?.bonus ?? actor.system.movement[choice].bonus;
    actor.update({
      [updateString]: stored - (Number(oldValue) || 0),
    });
  }

  deleteAttachmentsForItem(perk, actor);
}

/**
 * Handles the changing of the Defense Toughness Morphed bonus.
 * @param {Actor} actor The Actor whose bonus is changing
 */
export async function setMorphedToughnessBonus(actor) {
  let morphedBonus = 0;
  if (actor.system.trained.armors.ultraHeavy) {
    morphedBonus = CONFIG.E20.morphedToughness.ultraHeavy;
  } else if (actor.system.trained.armors.heavy) {
    morphedBonus = CONFIG.E20.morphedToughness.heavy;
  } else if (actor.system.trained.armors.medium) {
    morphedBonus = CONFIG.E20.morphedToughness.medium;
  } else if (actor.system.trained.armors.light) {
    morphedBonus = CONFIG.E20.morphedToughness.light;
  }

  await actor.update ({
    "system.canSetToughnessBonus": true,
    "system.defenses.toughness.morphed": morphedBonus,
  });
}

/**
 * Handles adding subperks that have an associated role
 * @param {Perk} newPerk The new perk that is being added to the actor from the faction.
 * @param {Role} currentRole The current role assigned to the actor.
 * @param {Actor} actor The actor that the faction is being dropped on.
 */
export async function setRoleVatiantPerks(newPerk, currentRole, actor) {
  for (const [key, perk] of Object.entries(newPerk.system.items)) {
    if (currentRole?.name == perk.role) {
      const itemToCreate = await fromUuid(perk.uuid);
      // A pick of its own is a rule, asked when it is created (Perk choice P4 - no old picker).
      const createdPerk = await Item.create(itemToCreate, { parent: actor });
      createdPerk.setFlag('essence20', 'collectionId', key);
      createdPerk.setFlag('essence20', 'parentId', newPerk._id);
      // The variant Perk's OWN uuid, not the container's (newPerk, e.g. Be A Hero) - findPerk()
      // (mechanics/characters/perks.mjs) matches a specific Perk ID against exactly this field, so stamping
      // the container's id here made every ID-keyed hook checking for the variant itself
      // silently never match.
      createdPerk.update({
        "_stats.compendiumSource": itemToCreate.uuid,
      });
    }
  }
}

/**
 * Handles updating the perk name with the advancement data.
 * @param {Perk} perk The perk whose name is getting updated.
 * @param {String} originalName The name from the perk being added.
 */
export function setPerkAdvancesName(perk, originalName) {
  let localizedString = null;
  switch (perk.system.advances.type) {
  case 'area':
    localizedString = perk.system.advances.currentValue + "' x " + perk.system.advances.currentValue + "'";
    break;
  case 'damage':
    localizedString = "+" + perk.system.advances.currentValue + " Damage";
    break;
  case 'die':
    localizedString = '1d' + perk.system.advances.currentValue;
    break;
  case 'number':
    localizedString = perk.system.advances.currentValue;
    break;
  case 'rerolls':
    localizedString = "Reroll " + perk.system.advances.currentValue + "s";
    break;
  case 'upshift':
    localizedString = '\u2191' + perk.system.advances.currentValue;
    break;
  }

  const newName = `${originalName} (${localizedString})`;

  perk.update({
    "name": newName,
  });
}
