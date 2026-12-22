# Moving from Konga 0.14

Konga Reborn prioritizes Kong Gateway 3.x management. The original source remains in Git history. The Node 12, Sails 0.12, AngularJS, Bower, Grunt and native node-sass dependency trees have been retired. The new server stores no user or node database.

1. Keep the old installation and its database backup separate. Recreate accounts and connections with the environment settings in the [README](../README.md). Do not copy the old environment file.
   For protected gateways, follow the [Admin API authentication guide](admin-auth.md). Recreate the original connection type and credentials on the server.
2. Start with a read-only connection. Check the version, workspace, services, routes, plugins and upstream targets. Each configured node uses one set of upstream permissions.
3. Test changes on a staging gateway. Kong validates the fields. Foreign references use UUIDs. Expand records to edit nested fields. Use one row per array or set value, including strings containing commas. Maps have separate key and value controls. Reordering map rows helps editing, but Kong determines their display order after saving. Use JSON mode for advanced edits. On edit, set a field to `null` to clear it. In the form, choosing a **(default)** option or emptying a required field that has a default sends that default. Omitted fields stay unchanged.
4. Verify consumer credentials, ACL groups and plugin configuration separately. Use Kong 3.x ACL `allow` and `deny` fields, and review legacy regular-expression routes against the [Kong breaking changes](https://developer.konghq.com/gateway/breaking-changes/).

## Snapshot boundaries

The `konga-reborn/1` JSON format covers the collections in [SnapshotsService](../api/services/SnapshotsService.js) and nested upstream targets. It excludes consumer credentials, ACL memberships, users, connection secrets and Enterprise-only resources such as RBAC policy and consumer groups. A plugin assigned to a consumer group stops the import unless the destination already has a group with the same UUID. It is a configuration transfer aid. Maintain a separate tested database backup for disaster recovery.

Use only a trusted file with an empty compatible destination. Import preserves UUIDs, creates dependencies first and stops at the first error. It does not delete existing entries, overwrite conflicts or roll back completed writes. Stay on the page until completion. Masked secrets and environment-specific references may need manual replacement. Recreate credentials and ACL memberships before directing traffic to the destination.

Planning checks duplicate IDs, supported internal references, target ownership and the 1 MiB limit for each serialized write. A snapshot is a series of reads, so export while configuration is stable. During transfer, the console prevents gateway changes and navigation within the tab. Closing the tab or losing connectivity can interrupt the operation. Inspect the destination before retrying an incomplete or uncertain write. Individual export responses are limited to 16 MiB.

## Work still to migrate

- Existing Konga databases, legacy snapshot formats, scheduled backups and remote consumer imports.
- In-app account and node administration, LDAP and finer-grained user permissions.
- Scheduled API health checks, Slack and email alerts, Netdata dashboards and derived consumer access reports.
- Helm packaging, per-connection client certificates, licensed Enterprise integration tests.

No Kong Manager sources are bundled. The reference checks used the [API service](https://github.com/Kong/kong-manager/blob/bddbcf1cc9554f9cc2bd093f6928219df4ed81cd/src/services/apiService.ts), [info store](https://github.com/Kong/kong-manager/blob/bddbcf1cc9554f9cc2bd093f6928219df4ed81cd/src/stores/info.ts) and [target health actions](https://github.com/Kong/kong-manager/blob/bddbcf1cc9554f9cc2bd093f6928219df4ed81cd/src/pages/upstreams/TargetList.vue).
