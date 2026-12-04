/**
 * What a Perk's Details tab shows of its pick set-up (docs/PERK_CHOICE_MIGRATION_PLAN.md §2.5): only the sub-Perk choice
 * list (system.items), for an item whose rules pick its sub-Perks (a pickSubPerk step). The pick itself shows on the
 * Rules tab with its "change" button. (The old picker's read-only legacy notice went with its fields in Perk choice P4.)
 * Plain Node safe: imports only other pure rules modules.
 */

import { hasSubPerkPick } from "./choice-checks.mjs";

/**
 * @param {Item|Object} item   The Perk (a document or plain data).
 * @returns {{showSubPerkList: Boolean}}
 */
export function perkChoiceDetails(item) {
  return { showSubPerkList: hasSubPerkPick(item) };
}
