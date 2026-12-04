import { item } from './templates/item.mjs';
import { itemDescription } from './templates/item-description.mjs';

export class HangUpItemData extends foundry.abstract.TypeDataModel {
  static defineSchema() {
    return {
      ...item(),
      ...itemDescription(),
      // (Augmented's old hasChoice / choiceType / choice went in Perk choice P4: its damage type is a ChoiceSet rule; an
      // old copy's pick is kept in flags by Essence20Item.migrateData.)
    };
  }
}
