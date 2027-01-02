# Plugin starter for coding jobs

Copy `template/plugin.ts` to a new `plugins/<id>/plugin.ts` in the coding job's isolated worktree. Give the manifest a unique ID, declare every resource and command, and implement only those handlers. Use `PluginDefinition` and `PluginManifest` from `src/server/plugins.ts`. A handler receives the current actor, Space, epoch and operation; it does not receive a model credential or a host shell.

The coding job can list/read this template, create a new plugin, run its tests and offer its diff in a PR. The starter is deliberately not imported by the application. Generated code has **no runtime authority** merely because it exists in the repository. Installation is a separate reviewed code change that explicitly registers the definition; each Space owner then grants exact commands. A new manifest version requires a new grant.

For review, show the manifest's commands, roles, mutations and resources alongside the full source diff and test results. A reviewer must inspect any file, network, model, device or repository access the implementation attempts. Source code may not grant itself permissions or change the host's authorization rules. Do not execute a generated plugin inside the server before its code review and installation decision.

The contract test in `tests/app/plugin-sdk.test.ts` verifies that the starter manifest registers, has no grant by default, and works only after an owner grants its one read command. A generated plugin needs the same test adapted to its own commands, including denied access and revocation for each mutation.
