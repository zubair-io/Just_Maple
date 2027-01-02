import { Node } from '@tiptap/core'

const assetPath = /^\/notebooks\/assets\/([a-f0-9-]{36})$/

export const NotebookImage = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      asset: { default: null },
      alt: { default: '' },
    }
  },
  parseHTML() {
    return [{ tag: 'img[src^="/notebooks/assets/"]', getAttrs: (element) => {
      const match = assetPath.exec((element as HTMLElement).getAttribute('src') ?? '')
      return match ? { asset: match[1], alt: (element as HTMLElement).getAttribute('alt') ?? '' } : false
    } }]
  },
  renderHTML({ node }) {
    return ['img', { src: `/notebooks/assets/${node.attrs['asset']}`,
      alt: node.attrs['alt'] ?? '', loading: 'lazy' }]
  },
})
