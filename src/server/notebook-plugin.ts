import { all, db, one, requireThat, run, word } from './store'
import { PluginHost, type PluginManifest } from './plugins'
import { createNotebook, listNotebooks, pageVersions, readPage, restorePage, savePage, searchPages } from './notebooks'
import { inspectLegacyDocuments, migrateLegacyDocuments } from './notebook-migration'

const manifest: PluginManifest = {
  id: 'notebooks', version: 1, resources: ['notebook', 'page'], commands: [
    { name: 'list', resource: 'notebook', role: 'viewer', mutates: false },
    { name: 'read', resource: 'page', role: 'viewer', mutates: false },
    { name: 'versions', resource: 'page', role: 'viewer', mutates: false },
    { name: 'search', resource: 'notebook', role: 'viewer', mutates: false },
    { name: 'create', resource: 'notebook', role: 'editor', mutates: true },
    { name: 'save', resource: 'page', role: 'editor', mutates: true },
    { name: 'restore', resource: 'page', role: 'editor', mutates: true },
    { name: 'inspect-migration', resource: 'notebook', role: 'owner', mutates: false },
    { name: 'migrate', resource: 'notebook', role: 'owner', mutates: true },
  ],
}

export const notebookHost = new PluginHost([{ manifest, handlers: {
  list: ({ actor, space }) => listNotebooks(actor, space),
  read: ({ actor, space }, input: any) => readPage(actor, space, word(input.page), input.version),
  versions: ({ actor, space }, input: any) => pageVersions(actor, space, word(input.page)),
  search: ({ actor, space }, input: any) => searchPages(actor, space, input.query),
  create: ({ actor, space, epoch, operation }, input: any) =>
    createNotebook(actor, space, epoch, input.title, operation!),
  save: ({ actor, space, epoch, operation }, input: any) =>
    savePage(actor, space, epoch, word(input.notebook), input.page ? word(input.page) : null,
      input.base, input.title, input.tree, operation!),
  restore: ({ actor, space, epoch, operation }, input: any) =>
    restorePage(actor, space, epoch, word(input.page), input.from, input.base, operation!),
  'inspect-migration': ({ actor, space }) => inspectLegacyDocuments(actor, space),
  migrate: ({ actor, space }) => migrateLegacyDocuments(actor, space),
} }])

db.exec('CREATE TABLE IF NOT EXISTS notebook_plugin_setup(space TEXT PRIMARY KEY, at INTEGER NOT NULL)')

function install(space: string, owner: string) {
  requireThat(one("SELECT 1 FROM members WHERE space=? AND person=? AND role='owner'", space, owner))
  if (one('SELECT 1 FROM notebook_plugin_setup WHERE space=?', space)) return
  for (const command of manifest.commands)
    run('INSERT INTO plugin_grants VALUES(?,?,?,?,?,?)',
      space, manifest.id, manifest.version, command.name, owner, Date.now())
  run('INSERT INTO plugin_grant_changes(space,plugin,version,actor,commands,at) VALUES(?,?,?,?,?,?)',
    space, manifest.id, manifest.version, owner,
    JSON.stringify(manifest.commands.map((command) => command.name).sort()), Date.now())
  run('INSERT INTO notebook_plugin_setup VALUES(?,?)', space, Date.now())
}

// Initial installation is part of the first-party Notebook rollout. The setup
// marker prevents a later startup from silently restoring a revoked grant.
export function bootstrapNotebooks() {
  return db.transaction(() => {
    for (const row of all(`SELECT s.id space,m.person owner FROM spaces s
      JOIN members m ON m.space=s.id AND m.role='owner'
      LEFT JOIN notebook_plugin_setup n ON n.space=s.id WHERE n.space IS NULL`))
      install(row.space, row.owner)
  }).immediate()
}

export function installNotebookForSpace(space: string, owner: string) {
  install(space, owner)
}

