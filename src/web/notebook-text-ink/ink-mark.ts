import { closeHistory } from '@tiptap/pm/history';
import { Mark, mergeAttributes } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import { inheritSelectedInk } from './ink-paste';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { INK_SHAPES, trimRange, type InkShape } from './ink-geometry';

/**
 * A word mark drawn in ink: `circle`, `strike`, `underline` or `highlight`,
 * in a colour. Named `inkMark` so it never clashes with the typed
 * underline, strike and highlight marks.
 *
 * The mark only records which characters are marked. It renders as a
 * plain `<mark data-ink>` with no visible style; the ink itself is drawn by
 * `overlay.ts` from the text's laid-out boxes, so it
 * follows the words when they grow or wrap.
 *
 * Growth: the mark is inclusive, so letters typed inside the marked word
 * or right after its last character join it ("cool!" → "cooool!" stays
 * circled). Letters typed right before its first character do not. A mark
 * never ends in whitespace: a space typed after the word is taken out of
 * the mark at once, so the next word typed is not swallowed.
 *
 * Several ink marks can sit on the same text (a struck and circled word):
 * the mark does not exclude itself.
 */

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    inkMark: {
      /** Mark the selection, or `from`–`to`, with a shape in a colour. */
      setInkMark: (attrs: {
        shape: InkShape;
        color: string;
        from?: number;
        to?: number;
      }) => ReturnType;
      /** Remove every ink mark from the selection. */
      unsetInkMarks: () => ReturnType;
    };
  }
}

export const DEFAULT_INK_COLOR = '#d94e3b';

/** Colours are kept to `#rgb`…`#rrggbbaa` or a CSS colour name, so they can be written as an HTML attribute. */
export function safeInkColor(value: unknown): string {
  const text = String(value ?? '').trim();
  return /^#[0-9a-f]{3,8}$/i.test(text) || /^[a-z]{3,20}$/i.test(text) ? text : DEFAULT_INK_COLOR;
}

export function safeInkShape(value: unknown): InkShape {
  return INK_SHAPES.includes(value as InkShape) ? (value as InkShape) : 'circle';
}

export const InkMark = Mark.create({
  name: 'inkMark',
  inclusive: true,
  excludes: '',
  // Outermost, so one `<mark>` element spans bold or italic text inside it.
  priority: 1100,

  addAttributes() {
    return {
      shape: {
        default: 'circle',
        parseHTML: (el) => safeInkShape(el.getAttribute('data-ink')),
        renderHTML: (attrs) => ({ 'data-ink': safeInkShape(attrs['shape']) }),
      },
      color: {
        default: DEFAULT_INK_COLOR,
        parseHTML: (el) => safeInkColor(el.getAttribute('data-color')),
        renderHTML: (attrs) => ({ 'data-color': safeInkColor(attrs['color']) }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'mark[data-ink]', priority: 60 }];
  },

  renderHTML({ HTMLAttributes, mark }) {
    const descriptions = { circle: 'Circled', strike: 'Struck through', underline: 'Underlined', highlight: 'Highlighted' };
    return [
      'mark',
      mergeAttributes(HTMLAttributes, {
        class: 'jm-ink-mark',
        'aria-description': descriptions[safeInkShape(mark.attrs['shape'])],
        style: 'background: transparent; color: inherit',
      }),
      0,
    ];
  },

  addCommands() {
    return {
      setInkMark:
        ({ shape, color, from, to }) =>
        ({ tr, state, dispatch }) => {
          const asked = { from: from ?? state.selection.from, to: to ?? state.selection.to };
          if (asked.from >= asked.to) return false;
          // Never the spaces at either end: a loop or line that crosses a space marks only the words.
          const trimmed = trimRange(
            state.doc.textBetween(asked.from, asked.to, '\n', '\ufffc'),
            asked.from,
            asked.to,
          );
          if (!trimmed) return false;
          const { from: start, to: end } = trimmed;
          if (dispatch) {
            // Its own undo step, apart from the stroke or typing before it.
            closeHistory(tr);
            tr.addMark(
              start,
              end,
              this.type.create({ shape: safeInkShape(shape), color: safeInkColor(color) }),
            );
          }
          return true;
        },
      unsetInkMarks:
        () =>
        ({ tr, state, dispatch }) => {
          const { from, to } = state.selection;
          if (from >= to) return false;
          if (dispatch) tr.removeMark(from, to, this.type);
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    const type = this.type;
    return [
      new Plugin({
        key: new PluginKey('jmInkMarkTrim'),
        props: {
          transformPasted(slice, view) {
            const content = inheritSelectedInk(slice.content, view.state);
            return content === slice.content ? slice : new Slice(content, slice.openStart, slice.openEnd);
          },
        },
        // Take trailing whitespace out of an ink mark, in the same undo step as the typing.
        appendTransaction: (transactions, _old, state) => {
          const tr = state.tr;
          // At the start of a block ProseMirror inherits marks from the right.
          // Only ink has an asymmetric edge: typing before a circled word stays outside.
          const { empty, $from } = state.selection;
          if (empty && $from.parentOffset === 0 && !state.storedMarks) {
            const marks = $from.marks();
            if (type.isInSet(marks)) tr.setStoredMarks(type.removeFromSet(marks));
          }
          if (!transactions.some((t) => t.docChanged)) return tr.storedMarksSet ? tr : null;
          state.doc.descendants((node, pos) => {
            if (!node.isTextblock) return true;
            node.forEach((child, offset, index) => {
              if (!child.isText || !type.isInSet(child.marks)) return;
              const trailing = /\s+$/.exec(child.text ?? '');
              if (!trailing) return;
              const next = index + 1 < node.childCount ? node.child(index + 1) : null;
              const end = pos + 1 + offset + child.nodeSize;
              for (const mark of child.marks.filter((m) => m.type === type)) {
                // Inner whitespace stays: the mark continues after it.
                if (next && mark.isInSet(next.marks)) continue;
                tr.removeMark(end - trailing[0].length, end, mark);
              }
            });
            return false;
          });
          return tr.docChanged || tr.storedMarksSet ? tr : null;
        },
      }),
    ];
  },
});
