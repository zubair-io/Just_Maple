import { Fragment, type Mark, type NodeType } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';

/** A replacement inherits only ink covering every character of the selected text. */
export function inheritSelectedInk(content: Fragment, state: EditorState): Fragment {
  const { $from, $to, empty } = state.selection;
  if (empty || !$from.sameParent($to)) return content;
  let marks: readonly Mark[] | undefined;
  $from.parent.nodesBetween($from.parentOffset, $to.parentOffset, (node) => {
    if (!node.isText) marks = [];
    else
      marks = marks
        ? marks.filter((mark) => mark.isInSet(node.marks))
        : node.marks.filter((mark) => mark.type === state.schema.marks['inkMark']);
  });
  if (!marks?.length) return content;
  return addInk(content, $from.parent.type, marks);
}

function addInk(content: Fragment, parent: NodeType, ink: readonly Mark[]): Fragment {
  return Fragment.fromArray(
    content.content.map((node) => {
      if (!node.isLeaf) return node.copy(addInk(node.content, node.type, ink));
      if (!node.isText) return node;
      let marks = node.marks;
      for (const mark of ink) {
        if (parent.allowsMarkType(mark.type) && !marks.some((m) => m.type.excludes(mark.type)))
          marks = mark.addToSet(marks);
      }
      return node.mark(marks);
    }),
  );
}
