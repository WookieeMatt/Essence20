import { slugifySpecializationName } from "../../util/utils.mjs";
import { settle } from "./retire-bonds.mjs";

/**
 * The `specialization` item type is gone - the last step of the Specialization redesign. Specializations have been
 * actor data for a while (system.skills.<skill>.specializations.<slug>, util/utils.mjs#slugifySpecializationName), and
 * migrateActorData converted the old items while the type was still registered. This picks up any left over: each
 * old Specialization item on a character becomes an entry under its Skill (same name, shift and Specialized box) and
 * the item is deleted - from world actors, unlinked tokens on every scene, the Items directory, and world and module
 * compendiums. One on no character (the Items directory, an Item compendium) is only deleted: it was never anyone's.
 *
 * With the type out of system.json the items load as invalid documents, so - as with Bonds (retire-bonds.mjs) -
 * everything here reads the raw source. Run from migrateWorld; a Specialization the Skill already has by that name
 * isn't added twice, so a second run (or one after an interrupted run) only deletes.
 */

export const RETIRED_SPECIALIZATION_TYPE = 'specialization';

const isOldSpecialization = data => data?.type == RETIRED_SPECIALIZATION_TYPE;

const sameName = (a, b) => String(a ?? '').trim().toLowerCase() == String(b ?? '').trim().toLowerCase();

/**
 * The skill-data entries for a set of old Specialization items.
 * @param {Object[]} items      Specialization item source: [{_id, name, system: {skill, shift, isSpecialized}}]
 * @param {Object} skills       The actor's system.skills source now.
 * @returns {Object}            Update data: {"system.skills.<skill>.specializations.<slug>": {...}}.
 */
export function specializationEntries(items, skills = {}) {
  const update = {};
  const added = {};
  for (const item of items) {
    const skill = item.system?.skill;
    const name = String(item.name ?? '').trim();
    if (!skill || !name || !skills?.[skill]) {
      continue;
    }

    const existing = { ...(skills[skill].specializations ?? {}), ...(added[skill] ?? {}) };
    if (Object.values(existing).some(spec => sameName(spec?.name, name))) {
      continue;
    }

    const key = slugifySpecializationName(name, existing);
    const entry = {
      name, shift: item.system?.shift ?? 'd20', isSpecialized: item.system?.isSpecialized ?? true,
      edge: false, shiftUp: 0, shiftDown: 0, snag: false, granted: false,
    };
    (added[skill] ??= {})[key] = entry;
    update[`system.skills.${skill}.specializations.${key}`] = entry;
  }

  return update;
}

/**
 * What retiring an actor's old Specializations takes, from its source: the update and the item ids to delete - or null
 * when it holds none.
 * @param {Object} source   The actor's source ({system, items: [...]}), invalid embedded items included.
 * @returns {{update: Object, ids: String[]}|null}
 */
export function retireSpecializationsPlan(source) {
  const items = (source?.items ?? []).filter(isOldSpecialization);
  if (!items.length) {
    return null;
  }

  return { update: specializationEntries(items, source.system?.skills), ids: items.map(item => item._id) };
}

const valueAt = (data, path) => path.split('.').reduce((value, key) => value?.[key], data);

/** Write the entries, then delete the items: a run stopped in between finds the entries there and only deletes. */
async function retireFrom(document, plan) {
  const paths = Object.keys(plan.update);
  if (paths.length) {
    await settle(() => document.update(plan.update), () => paths.every(path => valueAt(document._source, path)?.name == plan.update[path].name));
  }

  await settle(() => document.deleteEmbeddedDocuments('Item', plan.ids), () => !document._source.items.some(item => plan.ids.includes(item._id)));
  return plan.ids.length;
}

/**
 * Retire one actor's old Specializations - a world actor or one in a compendium.
 * @param {Actor} actor
 * @returns {Promise<Number>}  How many items it held.
 */
export async function retireActorSpecializations(actor) {
  const plan = retireSpecializationsPlan(actor?._source);
  return plan ? retireFrom(actor, plan) : 0;
}

/**
 * Retire an unlinked token's own old Specializations (the ones its delta holds), written to the delta itself - the
 * token's actor can't be rebuilt while it holds an invalid item. Its Skills as they read now (its own, else its base
 * actor's) decide what is already there.
 * @param {TokenDocument} token
 * @returns {Promise<Number>}
 */
export async function retireTokenSpecializations(token) {
  const delta = token?.delta;
  const items = (delta?._source?.items ?? []).filter(isOldSpecialization);
  if (!items.length) {
    return 0;
  }

  const skills = delta._source.system?.skills ?? token.baseActor?._source?.system?.skills ?? {};
  return retireFrom(delta, { update: specializationEntries(items, skills), ids: items.map(item => item._id) });
}

/**
 * Retire every old Specialization item in the world. Each document on its own, so one that fails doesn't stop the rest.
 * @returns {Promise<{actors: Number, specializations: Number, items: Number, failed: Number}>}
 */
export async function retireWorldSpecializations() {
  const tally = { actors: 0, specializations: 0, items: 0, failed: 0 };
  const retire = async (actor, token = null) => {
    try {
      const moved = token ? await retireTokenSpecializations(token) : await retireActorSpecializations(actor);
      if (moved) {
        tally.actors++;
        tally.specializations += moved;
      }
    } catch (error) {
      tally.failed++;
      console.error(`essence20 | could not move ${actor?.name}'s Specializations`, error);
    }
  };

  // Unlinked tokens first: until their own invalid items are gone, changing their base actor fails to rebuild them.
  for (const scene of game.scenes ?? []) {
    for (const token of scene.tokens ?? []) {
      if (!token.actorLink) {
        await retire(token.actor ?? token, token);
      }
    }
  }

  for (const actor of game.actors ?? []) {
    await retire(actor);
  }

  const loose = (game.data?.items ?? []).filter(isOldSpecialization).map(item => item._id);
  if (loose.length) {
    try {
      await Item.deleteDocuments(loose);
      tally.items += loose.length;
    } catch (error) {
      tally.failed++;
      console.error('essence20 | could not delete the Items-directory Specializations', error);
    }
  }

  for (const pack of game.packs ?? []) {
    const system = pack.metadata?.system;
    if (!['world', 'module'].includes(pack.metadata?.packageType) || !['Actor', 'Item'].includes(pack.documentName)
      || (system && system != 'essence20')) {
      continue;
    }

    try {
      const index = await pack.getIndex({ fields: pack.documentName == 'Item' ? ['type'] : ['items'] });
      const ids = pack.documentName == 'Item'
        ? index.filter(isOldSpecialization).map(entry => entry._id)
        : index.filter(entry => (entry.items ?? []).some(isOldSpecialization)).map(entry => entry._id);
      if (!ids.length) {
        continue;
      }

      const wasLocked = pack.locked;
      if (wasLocked) await pack.configure({ locked: false });
      try {
        if (pack.documentName == 'Item') {
          await Item.deleteDocuments(ids, { pack: pack.collection });
          tally.items += ids.length;
        } else {
          for (const id of ids) {
            await retire(await pack.getDocument(id));
          }
        }
      } finally {
        if (wasLocked) await pack.configure({ locked: true });
      }
    } catch (error) {
      tally.failed++;
      console.error(`essence20 | could not retire the Specializations in ${pack.collection}`, error);
    }
  }

  if (tally.specializations) {
    ui.notifications.info(game.i18n.format('E20.SpecializationsRetired', { count: tally.specializations, actors: tally.actors }), { permanent: true });
  }

  return tally;
}
