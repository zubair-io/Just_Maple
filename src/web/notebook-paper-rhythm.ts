/**
 * Keeps every block of a page on the paper's lines (memo-pages design §2,
 * Rhythm). Text already takes whole 26 px lines; an image, a code block, a
 * table, a recording or anything else whose height is not a whole number of
 * lines gets just enough space under it (`padding-block-end`) to end on a
 * rule, so the text below it sits on the rules again.
 *
 * 1. After each update, and whenever a block changes size (one
 *    ResizeObserver), the top-level blocks are measured in the next frame.
 * 2. Each block's natural height is its height less the space added to it;
 *    the space it needs is what rounds that up to whole lines.
 * 3. The spaces are node decorations, so ProseMirror draws them itself. The
 *    editor's DOM is never changed behind its back: it would redraw the
 *    block, which would then be measured again, without end.
 *
 * Only while the editor's container is on paper (`data-paper`); off paper
 * the spaces are removed.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

interface Space {
  /** The space added under the block. */
  readonly pad: number;
  /** The block's own bottom padding, which the space adds to. */
  readonly base: number;
}

const key = new PluginKey<DecorationSet>('jmPaperRhythm');

/** Measure the page's blocks again (the paper changed). */
/**
 * How much the element is enlarged by `zoom` on it and on what holds it (a locked
 * page zooms its sheet). A measured box is that many times its laid-out size: at
 * 240 % a one-line title measured 62 px against its 26 px line, was taken to wrap,
 * and every block was padded to the next rule that was not there.
 */
export function cssZoom(el: Element): number {
  const own = (el as { currentCSSZoom?: number }).currentCSSZoom;
  if (typeof own === 'number' && own > 0) return own;
  let zoom = 1;
  for (let at: Element | null = el; at; at = at.parentElement) {
    const z = parseFloat(getComputedStyle(at).zoom);
    if (Number.isFinite(z) && z > 0) zoom *= z;
  }
  return zoom;
}

export function refreshRhythm(view: EditorView): void {
  view.dispatch(view.state.tr.setMeta('addToHistory', false).setMeta('jmPaperRhythm', true));
}

function spaceAt(state: EditorState, pos: number, end: number): Space | null {
  const found = key.getState(state)?.find(pos, end) ?? [];
  const deco = found.find((d) => d.from === pos && d.spec['space']);
  return deco ? (deco.spec['space'] as Space) : null;
}

export const PaperRhythm = Extension.create<{ line: number }>({
  name: 'paperRhythm',

  addOptions() {
    return { line: 26 };
  },

  addProseMirrorPlugins() {
    const step = this.options.line;
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            const next = tr.getMeta(key);
            if (next instanceof DecorationSet) return next;
            return set.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations: (state) => key.getState(state),
        },
        view(view) {
          let frame = 0;
          let watched = new Set<Element>();
          const sizes =
            typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule());

          const watch = () => {
            const now = new Set(Array.from(view.dom.children));
            for (const el of watched) if (!now.has(el)) sizes?.unobserve(el);
            for (const el of now) if (!watched.has(el)) sizes?.observe(el);
            watched = now;
          };

          const measure = () => {
            frame = 0;
            if (!view.dom.isConnected) return;
            watch();
            const state = view.state;
            const onPaper = !!view.dom.parentElement?.closest('[data-paper]');
            const decos: Decoration[] = [];
            const zoom = cssZoom(view.dom);
            let changed = false;
            state.doc.forEach((node, pos) => {
              const end = pos + node.nodeSize;
              const had = spaceAt(state, pos, end);
              const dom = view.nodeDOM(pos);
              let space: Space | null = null;
              if (onPaper && dom instanceof HTMLElement) {
                const height = dom.getBoundingClientRect().height / zoom - (had?.pad ?? 0);
                if (height > 0) {
                  const whole = Math.ceil((height - 0.5) / step) * step;
                  const pad = Math.round((whole - height) * 100) / 100;
                  const base =
                    had?.base ?? (parseFloat(getComputedStyle(dom).paddingBlockEnd) || 0);
                  if (pad >= 0.25) space = { pad, base };
                }
              }
              if (Math.abs((had?.pad ?? 0) - (space?.pad ?? 0)) >= 0.25) changed = true;
              else space = had;
              if (space)
                decos.push(
                  Decoration.node(
                    pos,
                    end,
                    { style: `padding-block-end: ${space.base + space.pad}px` },
                    { space },
                  ),
                );
            });
            if (!changed) return;
            view.dispatch(
              state.tr
                .setMeta(key, DecorationSet.create(state.doc, decos))
                .setMeta('addToHistory', false),
            );
          };

          const schedule = () => {
            if (!frame) frame = requestAnimationFrame(measure);
          };
          schedule();

          return {
            // Measuring finds nothing to change once every block is on the lines.
            update: () => schedule(),
            destroy: () => {
              if (frame) cancelAnimationFrame(frame);
              sizes?.disconnect();
            },
          };
        },
      }),
    ];
  },
});
