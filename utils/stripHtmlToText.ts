import { decode } from 'html-entities';

const TAG = /<\/?[a-z][^<>]*>/gi;

/**
 * Strips HTML to plain text without reconstructable tags.
 * Entities are decoded first, so encoded tags are stripped too. Tags go until none
 * is left (removing one can join another), then any "<" that could still open a tag
 * is split from its name. Plain "a < b" and "<3" are not tags and stay.
 */
export function stripHtmlToText(input: string): string {
  if (!input) {
    return '';
  }

  let text = decode(input)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n');

  let previous: string;
  do {
    previous = text;
    text = text.replace(TAG, '');
  } while (text !== previous);

  return text
    .replace(/<(?=[a-z/!?])/gi, '< ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
