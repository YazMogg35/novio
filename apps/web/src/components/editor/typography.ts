import { createExtension } from '@blocknote/core';
import { Extension, textInputRule } from '@tiptap/core';

/** Arrows typed as text become the character, as in Notion (not in code). Backspace undoes it. */
const ARROWS: [RegExp, string][] = [
  [/->$/, '→'],
  [/<-$/, '←'],
  // "<-" has already become "←" when ">" is typed.
  [/←>$/, '↔'],
  [/=>$/, '⇒'],
];

const arrows = Extension.create({
  name: 'novioTypography',
  addInputRules() {
    return ARROWS.map(([find, replace]) => textInputRule({ find, replace }));
  },
});

export const typographyExtension = createExtension({
  key: 'novioTypography',
  tiptapExtensions: [arrows],
});
