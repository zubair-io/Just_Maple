import { access, db, event, hash, one, requireThat, run, word } from './store'

export type PluginCommand = {
  name: string
  resource: string
  role: 'viewer' | 'editor' | 'owner'
  mutates: boolean
}

export type PluginManifest = {
  id: string
  version: number
  resources: readonly string[]
  commands: readonly PluginCommand[]
}

export type PluginContext = { actor: string; space: string; epoch: number; operation?: string }
export type PluginHandler = (context: PluginContext, input: unknown) => unknown
export type PluginDefinition = {
  manifest: PluginManifest
  handlers: Readonly<Record<string, PluginHandler>>
}

db.exec(`
CREATE TABLE IF NOT EXISTS plugin_grants(
  space TEXT NOT NULL, plugin TEXT NOT NULL, version INTEGER NOT NULL,
  command TEXT NOT NULL, granted_by TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(space,plugin,command));
CREATE TABLE IF NOT EXISTS plugin_invocations(
  operation TEXT PRIMARY KEY, actor TEXT NOT NULL, space TEXT NOT NULL,
  epoch INTEGER NOT NULL, plugin TEXT NOT NULL, version INTEGER NOT NULL, command TEXT NOT NULL,
  digest TEXT NOT NULL, result TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plugin_grant_changes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, space TEXT NOT NULL, plugin TEXT NOT NULL,
  version INTEGER NOT NULL, actor TEXT NOT NULL, commands TEXT NOT NULL, at INTEGER NOT NULL);
`)

const identifier = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/

function validate(definition: PluginDefinition) {
  const { manifest, handlers } = definition
  requireThat(identifier.test(manifest.id) && manifest.id.length <= 80,
    'Invalid plugin identifier', 400)
  requireThat(Number.isSafeInteger(manifest.version) && manifest.version > 0,
    'Invalid plugin version', 400)
  const resources = new Set(manifest.resources)
  requireThat(resources.size === manifest.resources.length && resources.size > 0 &&
    [...resources].every((resource) => identifier.test(resource)), 'Invalid plugin resources', 400)
  const names = new Set<string>()
  for (const command of manifest.commands) {
    requireThat(identifier.test(command.name) && !names.has(command.name) &&
      resources.has(command.resource) &&
      (command.role === 'viewer' || command.role === 'editor' || command.role === 'owner') &&
      typeof command.mutates === 'boolean' &&
      (!command.mutates || command.role !== 'viewer') &&
      typeof handlers[command.name] === 'function', 'Invalid plugin command', 400)
    names.add(command.name)
  }
  requireThat(names.size > 0 && Object.keys(handlers).length === names.size,
    'Plugin handlers do not match the manifest', 400)
}

// This host runs trusted, built-in handlers only. External plugin code will run
// outside this process and receive just its authorized input and context.
export class PluginHost {
  private readonly definitions = new Map<string, PluginDefinition>()

  constructor(definitions: readonly PluginDefinition[]) {
    for (const definition of definitions) {
      validate(definition)
      requireThat(!this.definitions.has(definition.manifest.id), 'Duplicate plugin', 400)
      const manifest = Object.freeze({
        id: definition.manifest.id,
        version: definition.manifest.version,
        resources: Object.freeze([...definition.manifest.resources]),
        commands: Object.freeze(definition.manifest.commands.map((command) => Object.freeze({ ...command }))),
      })
      this.definitions.set(manifest.id, { manifest, handlers: Object.freeze({ ...definition.handlers }) })
    }
  }

  manifest(plugin: string) {
    const definition = this.definitions.get(plugin)
    requireThat(definition, 'Plugin unavailable', 404)
    return definition.manifest
  }

  authorize(actor: string, space: string, epoch: number, plugin: string, commandName: string) {
    const definition = this.definitions.get(plugin)
    requireThat(definition, 'Plugin unavailable', 404)
    const command = definition.manifest.commands.find((entry) => entry.name === commandName)
    requireThat(command, 'Plugin command unavailable', 404)
    const grant = access(actor, space, command.role)
    requireThat(actor !== space && grant.epoch === epoch && !grant.archived,
      'Space changed. Review this request again.', 409)
    requireThat(one(`SELECT 1 FROM plugin_grants
      WHERE space=? AND plugin=? AND version=? AND command=?`,
    space, plugin, definition.manifest.version, commandName),
    'Plugin command is not allowed in this Space', 403)
    return command
  }

  // The owner chooses the exact commands the Space may use. Changing the grant
  // advances the Space epoch, so queued commands cannot reuse an old decision.
  setGrant(actor: string, space: string, epoch: number, plugin: string,
    commands: readonly string[]) {
    return db.transaction(() => {
      const grant = access(actor, space, 'owner')
      requireThat(actor !== space && grant.epoch === epoch && !grant.archived,
        'Space changed. Review the plugin grant again.', 409)
      const manifest = this.manifest(plugin)
      const available = new Set(manifest.commands.map((command) => command.name))
      const selected = new Set(commands)
      requireThat(selected.size === commands.length &&
        [...selected].every((command) => available.has(command)), 'Unknown plugin command', 400)
      const current = db.query('SELECT command,version FROM plugin_grants WHERE space=? AND plugin=?')
        .all(space, plugin) as { command: string; version: number }[]
      if (current.length === selected.size &&
        current.every((row) => row.version === manifest.version && selected.has(row.command)))
        return { epoch, commands: [...selected] }
      run('DELETE FROM plugin_grants WHERE space=? AND plugin=?', space, plugin)
      for (const command of selected)
        run('INSERT INTO plugin_grants VALUES(?,?,?,?,?,?)',
          space, plugin, manifest.version, command, actor, Date.now())
      run('INSERT INTO plugin_grant_changes(space,plugin,version,actor,commands,at) VALUES(?,?,?,?,?,?)',
        space, plugin, manifest.version, actor, JSON.stringify([...selected].sort()), Date.now())
      run('UPDATE spaces SET epoch=epoch+1 WHERE id=? AND epoch=?', space, epoch)
      event(actor, space, 'plugin-grant')
      return { epoch: epoch + 1, commands: [...selected] }
    }).immediate()
  }

  invoke(actor: string, space: string, epoch: number, plugin: string,
    commandName: string, input: unknown, operation?: string) {
    return db.transaction(() => {
      const definition = this.definitions.get(plugin)
      requireThat(definition, 'Plugin unavailable', 404)
      const command = this.authorize(actor, space, epoch, plugin, commandName)

      const context = { actor, space, epoch, operation }
      if (!command.mutates) return definition.handlers[commandName](context, input)
      const key = word(operation, 100)
      const payload = JSON.stringify(input)
      requireThat(payload !== undefined, 'Invalid plugin input', 400)
      const digest = hash(payload)
      const previous = one('SELECT * FROM plugin_invocations WHERE operation=?', key)
      if (previous) {
        requireThat(previous.actor === actor && previous.space === space &&
          previous.epoch === epoch && previous.plugin === plugin &&
          previous.version === definition.manifest.version &&
          previous.command === commandName && previous.digest === digest,
        'Operation ID belongs to another plugin action', 409)
        return JSON.parse(previous.result)
      }
      const result = definition.handlers[commandName](context, input)
      requireThat(!(result instanceof Promise), 'Plugin actions must finish inside the transaction', 500)
      const receipt = JSON.stringify(result)
      requireThat(receipt !== undefined, 'Plugin action returned no receipt', 500)
      run('INSERT INTO plugin_invocations VALUES(?,?,?,?,?,?,?,?,?)', key, actor, space,
        epoch, plugin, definition.manifest.version, commandName, digest, receipt)
      event(actor, space, `plugin:${plugin}.${commandName}`)
      return result
    }).immediate()
  }
}
