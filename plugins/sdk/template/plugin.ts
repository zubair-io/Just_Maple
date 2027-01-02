import type { PluginDefinition, PluginManifest } from '../../../src/server/plugins'

// Copy this folder into plugins/<new-id>/, give it a unique manifest id, and
// change the handler. This source is inert until the app explicitly registers
// the reviewed definition and a Space owner grants its declared commands.
export const manifest = {
  id: 'starter.text',
  version: 1,
  resources: ['text'],
  commands: [{ name: 'measure', resource: 'text', role: 'viewer', mutates: false }],
} as const satisfies PluginManifest

export const definition: PluginDefinition = {
  manifest,
  handlers: {
    measure: (_context, input) => {
      if (!input || typeof input !== 'object' ||
          typeof (input as { text?: unknown }).text !== 'string')
        throw new Error('Provide text to measure')
      const text = (input as { text: string }).text
      const characters = [...text].length
      if (characters > 4_000) throw new Error('Text exceeds the starter limit')
      return { characters }
    },
  },
}
