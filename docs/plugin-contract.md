# Built-in plugin command boundary

The first version of `PluginHost` is a server-side boundary for trusted,
first-party plugins. It does not load third-party code or provide device
transport. Those follow in #148.

A manifest names a plugin, an integer contract version, resource kinds and
commands. Each command declares its resource kind, the minimum Space role and
whether it changes data. The host rejects duplicate or undeclared commands and
keeps a frozen copy of each manifest. Handlers do not grant themselves access.

Before a handler runs, the host checks current membership, role, Space epoch,
the owner's grant for that exact command and the manifest version. A changed
manifest requires a new grant. Only a Space owner can change grants; each
change advances the Space epoch and records who changed it. Revoked grants and
removed memberships are checked again even when a worker retries an operation
ID.

Mutating built-in handlers run inside the same SQLite transaction as their
idempotency receipt. They must finish synchronously and return JSON. This
contract is suitable for database-only actions. Network calls, local model
inference, Git operations and device commands need a durable dispatch/receipt
protocol; they must not execute inside this transaction. An external plugin
process will receive only the authorized context and input, never the host's
database handle.

A committed mutation also writes a scope-only invalidation event named
`plugin:<plugin>.<command>` in that transaction. Replaying the same operation
ID does not emit it again. Clients use the event feed to refresh their own
authorized Space projection; the feed does not carry page content or IDs.

Notebooks is the first built-in plugin using this boundary. Its list, read,
search, create, save, restore and owner-only import API calls pass through the host. It receives
an initial grant when a Space is created; existing Spaces receive that grant
once on upgrade. A setup record prevents later restarts from re-enabling a
grant the owner revoked. The UI for choosing grants and external plugin
installation are separate work. No unregistered plugin is executable.
