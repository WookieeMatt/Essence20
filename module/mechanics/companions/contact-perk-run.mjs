import { recordUse } from "../../rules/limits.mjs";
import { runSteps, stepContext } from "../../rules/steps.mjs";
import { countsTowardLimit, useAvailable, useRulesOf } from "../../rules/triggers.mjs";

/**
 * Running a Contact Perk's Use rules from a Contact's Summon card (Across the Stars p.130-131, Enigma of Combination
 * p.39): the players spend the Contact's Allegiance Points for the Perk's benefit.
 *
 * - The rules run for the character the card is for (its summoner), so "a member of your team", "an enemy" and the
 *   rest are seen from their side of the table; the Perk item itself stays on the Contact, which is where its Use
 *   limits (once a scene, once a story) are counted.
 * - A Perk with several Use rules offers a choice ("every enemy: 1 Energy" or "one enemy: 3 Energy").
 * - The Allegiance cost is the Use rule's own cost.allegiance, else the Perk's allegianceCost. It is paid after the
 *   leading picks (pickAlly, and any step marked beforeCost - targets, a require gate), so a cancelled pick costs
 *   nothing. Steps can spend more with {do: 'spend', resource: {allegiance: true}} ("an additional Allegiance Point
 *   may be spent") or give some back with gainResource.
 */

/** Steps that only choose who it's for - run before the Allegiance is paid. */
const PICK_FIRST = ['pickAlly'];

/** What a Use rule of this Perk costs in Allegiance Points. */
export function allegianceCostOf(perk, rule) {
  const own = Number(rule?.cost?.allegiance);
  if (Number.isFinite(own) && own >= 0 && rule?.cost?.allegiance !== undefined) {
    return own;
  }

  return Math.max(0, Number(perk?.system?.allegianceCost) || 0) || 1;
}

/** Whether this Perk runs through its rules (it has a Use rule), rather than only posting its name. */
export function hasContactRules(perk) {
  return useRulesOf(perk).length > 0;
}

async function pickRule(perk, available) {
  if (available.length == 1) {
    return available[0];
  }

  const picked = await foundry.applications.api.DialogV2.wait({
    window: { title: perk.name },
    classes: ['essence20', 'e20-window'],
    buttons: available.map(({ rule }, i) => ({ action: String(i), label: `${rule.label || `${perk.name} ${i + 1}`} (${allegianceCostOf(perk, rule)})` })),
    rejectClose: false,
  });
  return picked === null || picked === undefined ? null : available[Number(picked)];
}

/**
 * Use one of a Contact Perk's rules.
 * @param {Item} perk        The Contact Perk, embedded on the Contact.
 * @param {Actor} contact    The Contact.
 * @param {Actor} actor      Who it's used for (the summoner).
 * @param {Object} helpers
 * @param {Function} helpers.left   () => Allegiance Points the Contact has now.
 * @param {Function} helpers.pay    (amount) => Promise<Boolean>, spending them.
 * @param {Function} [helpers.pick] Which Use, when there are several (tests).
 * @returns {Promise<{ran: Boolean, chat: String[], cost: Number}|null>}  null when nothing happened.
 */
export async function runContactPerk(perk, contact, actor, { left, pay, pick = pickRule } = {}) {
  const uses = useRulesOf(perk).filter(({ rule, index }) => useAvailable(perk, rule, index));
  if (!uses.length) {
    return null;
  }

  const affordable = uses.filter(({ rule }) => allegianceCostOf(perk, rule) <= left());
  if (!affordable.length) {
    return { ran: false, chat: [], cost: Math.min(...uses.map(({ rule }) => allegianceCostOf(perk, rule))), short: true };
  }

  const chosen = await pick(perk, affordable);
  if (!chosen) {
    return null;
  }

  const { rule, index } = chosen;
  const cost = allegianceCostOf(perk, rule);
  const ctx = stepContext({ actor, item: perk, rule });
  ctx.contact = contact;
  const steps = Array.isArray(rule.steps) ? rule.steps : [];
  const first = steps.findIndex(step => !PICK_FIRST.includes(step?.do) && !step?.beforeCost);
  const leading = first < 0 ? steps : steps.slice(0, first);
  if (leading.length && !(await runSteps(leading, ctx))) {
    return { ran: false, chat: ctx.chat, cost };
  }

  if (!(await pay(cost))) {
    return null;
  }

  const finished = await runSteps(steps.slice(leading.length), ctx);
  if (finished && countsTowardLimit(rule, ctx)) {
    await recordUse(contact, rule, perk, index);
  }

  return { ran: true, chat: ctx.chat, cost, label: rule.label };
}
