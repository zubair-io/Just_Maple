import type { Node } from '@tiptap/pm/model';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

/** Join styled text before finding word boundaries. Inline objects and
 * mark-excluding text such as code interrupt a word. Keep attached punctuation. */
export function inkWords(block: Node, start: number) {
  const words: { from: number; to: number; text: string }[] = [];
  const ink = block.type.schema.marks['inkMark']!;
  if (!block.type.allowsMarkType(ink)) return words;
  let text = '';
  let base = start;
  function flush() {
    for (const match of text.matchAll(/\S+/gu)) {
      const token = match[0];
      const offset = base + match.index!;
      let head = 0;
      let opening: number | undefined;
      let hasWord = false;
      for (const part of segmenter.segment(token)) {
        if (!part.isWordLike && /^\p{P}+$/u.test(part.segment)) {
          if (/^[\p{Ps}\p{Pi}]/u.test(part.segment)) opening ??= part.index;
          continue;
        }
        if (hasWord) {
          const end = opening ?? part.index;
          words.push({ from: offset + head, to: offset + end, text: token.slice(head, end) });
          head = end;
        }
        opening = undefined;
        hasWord = true;
      }
      words.push({ from: offset + head, to: offset + token.length, text: token.slice(head) });
    }
    text = '';
  }
  block.forEach((child, offset) => {
    if (child.isText && !child.marks.some((mark) => mark.type.excludes(ink))) {
      if (!text) base = start + offset;
      text += child.text;
    } else if (text) flush();
  });
  if (text) flush();
  return words;
}

/** Callers supply one contiguous selection of markable text in a text block. */
export function wholeWordRange(doc: Node, from: number, to: number) {
  const pos = doc.resolve(from);
  if (!pos.sameParent(doc.resolve(to)) || !pos.parent.isTextblock) return null;
  const touched = inkWords(pos.parent, pos.start()).filter(
    (word) => word.from < to && word.to > from,
  );
  return touched.length ? { from: touched[0]!.from, to: touched[touched.length - 1]!.to } : null;
}
