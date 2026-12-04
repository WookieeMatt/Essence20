import fs from 'fs';

import { perkChoiceDetails } from './perk-choice-details.mjs';

/**
 * Perk choice P3 / P4 (docs/PERK_CHOICE_MIGRATION_PLAN.md §2.5, §2.6): the old picker's inputs, and since P4 its fields
 * and read-only legacy notice, are gone from the Perk Details tab; what is left is the sub-Perk choice list
 * (rules/perk-choice-details.mjs).
 */

const choiceSet = { type: 'ChoiceSet', key: 'skill', from: 'skill', legacy: 'system.choice' };
const subPerkTrigger = { type: 'Trigger', event: 'added', steps: [{ do: 'pickSubPerk', key: 'perks' }] };
const perk = ({ rules = [], ...system } = {}, flags = {}) => ({ flags, system: { rules, ...system } });

describe('perkChoiceDetails', () => {
  test('the sub-Perk list shows only with a pickSubPerk rule', () => {
    expect(perkChoiceDetails(perk({ rules: [subPerkTrigger] }))).toEqual({ showSubPerkList: true });
    expect(perkChoiceDetails(perk({ rules: [choiceSet] }))).toEqual({ showSubPerkList: false });
    // An old 'perks' picker setting no longer shows it (the field is gone; the kept flag isn't read here).
    expect(perkChoiceDetails(perk({}, { essence20: { legacyPicker: { hasChoice: true, choiceType: 'perks' } } })).showSubPerkList).toBe(false);
    expect(perkChoiceDetails(perk()).showSubPerkList).toBe(false);
  });

  test('copes with no item', () => {
    expect(perkChoiceDetails(undefined)).toEqual({ showSubPerkList: false });
  });
});

describe('Perk Details template (templates/item/details/perk.hbs)', () => {
  const template = fs.readFileSync('templates/item/details/perk.hbs', 'utf8');

  test.each(['hasChoice', 'choiceType', 'numChoices', 'choiceEssence', 'value', 'choice'])('no input for system.%s', field => {
    expect(template).not.toMatch(new RegExp(`name=["']system\\.${field}["']`));
  });

  test('the old labels and the legacy notice are gone; the retitled sub-Perk list is there', () => {
    expect(template).not.toMatch(/E20\.Perk(HasChoice|ChoiceType|ChoiceQuantity|LegacyChoice)\b/);
    expect(template).not.toMatch(/perkChoiceTypes/);
    expect(template).not.toMatch(/perkChoice\.legacyChoice/);
    expect(template).toMatch(/perkChoice\.showSubPerkList/);
    expect(template).toMatch(/E20\.PerkSubPerkChoiceList/);
  });

  test('the keys it uses exist in lang/en.json; the removed ones are gone', () => {
    const lang = JSON.parse(fs.readFileSync('lang/en.json', 'utf8')).E20;
    expect(lang.PerkSubPerkChoiceList).toEqual(expect.any(String));

    for (const key of ['PerkHasChoice', 'PerkChoiceType', 'PerkChoiceQuantity', 'PerkNumChoices', 'PerkPlural', 'PerkLegacyChoice',
      'PerkLegacyChoiceConvert', 'PerkLegacyChoiceRepick', 'PerkChoiceSkills', 'PerkChoiceNone']) {
      expect(lang[key]).toBeUndefined();
    }
  });

  test('the Hang-Up Details tab has no old picker inputs either', () => {
    const hangUp = fs.readFileSync('templates/item/details/hangUp.hbs', 'utf8');
    expect(hangUp).not.toMatch(/name=["']system\.(hasChoice|choiceType|choice)["']/);
  });
});
