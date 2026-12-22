<img src="public/gorilla.png" alt="A gorilla breaking out of its grave" width="116" align="right">

# Konga Reborn

[![CI](https://github.com/jeremyjpj0916/KongaReborn/actions/workflows/ci.yml/badge.svg)](https://github.com/jeremyjpj0916/KongaReborn/actions/workflows/ci.yml)

A self-hosted administration console for **Kong Gateway 3.x**. It modernizes [pantsel/konga](https://github.com/pantsel/konga) with Node.js, Fastify, Vue and Vite. Konga Reborn keeps Konga’s development history, MIT license and gateway workflows. This is an independent community project.

![Konga Reborn overview connected to a local Kong 3.16 gateway](docs/overview.png)

Use the sun or moon button in the header to switch between the dark and [light theme](docs/overview-light.png). The console remembers your choice in this browser. [Download the gorilla artwork](docs/brand/gorilla.png).

## Build from source

Follow the [step-by-step source build guide](docs/build.md) for prerequisites, environment settings, Node and Docker builds, startup checks and the local Kong test suite. For published builds, see [GitHub Packages, container images and release instructions](docs/releases.md).

### Node quick start

Use Node.js 24 or 26, npm, and an accessible Kong Admin API. The default URL is `http://127.0.0.1:8001`.

```sh
git clone https://github.com/jeremyjpj0916/KongaReborn.git
cd KongaReborn
npm ci --ignore-scripts
npm run build
cp .env.example .env
```

Set `KONGA_PASSWORD` in `.env` to a unique password of at least 12 characters. Adjust `KONG_ADMIN_URL` if needed, then run `npm start`. Open [localhost:1337](http://127.0.0.1:1337) and sign in through the browser prompt as **admin**. No Konga database is required.

For Docker, configure `.env` with a URL reachable **from the container**. Use the gateway’s Docker DNS name on a shared network or `http://host.docker.internal:8001` for an accessible host listener. Run `docker compose up --build`. The included Compose file publishes the console on loopback. Keep the Admin API on a private network.

## What you can do

- Switch between preconfigured nodes and workspaces. Inspect server counters, database status and enabled plugins.
- Manage services, routes, consumers, credentials, ACL memberships, plugins, upstreams and targets. View target health and mark health where supported.
- Manage certificates, CA certificates, SNIs, vaults, keys and key sets. Use the connected gateway’s schemas for forms or edit JSON directly.
- Filter the current page locally or submit a Kong tag filter. Open related routes, credentials and plugins from the parent row.
- Export a workspace configuration and create entries on an empty destination. **Snapshots omit consumer credentials and ACL memberships.** They can contain private keys and plugin secrets. Store them securely.

Read [Migration and limitations](docs/migration.md) before switching from Konga or attempting a restore.

## Editing gateway configuration

The editor uses the connected gateway’s entity and plugin schemas. New fields on supported entities appear in the form or under **Advanced fields**. Expand a record such as **Healthchecks → Passive → Unhealthy** to edit individual values. Lists and maps have add, remove and reorder controls. Kong determines the order of map keys when the data is reloaded.

Field descriptions, defaults and constraints come from the schema when supplied. The editor checks required values, types, ranges, lengths, allowed values, duplicate set members and supported conditional rules. Kong performs the final validation, including custom plugin rules and Lua patterns. Use **JSON** for advanced edits or when a schema is unavailable. Unknown field types use a JSON control so their values can still be edited.

## Gallery

Follow checkout traffic through a sample storefront on Kong OSS 3.9.5.

**Services** · Compare backend URLs and tags, then open the routes for `checkout` from its row.

![Six storefront services with their destinations, tags and links to routes and plugins](docs/gallery/services.png)

**Route editor** · See how the `submit-order` route matches requests by host, path and HTTP method. Kong’s schema supplies the form fields.

![Edit route form for POST requests to shop.example.org/v1/orders](docs/gallery/route-editor.png)

**Upstream editor** · Expand the nested passive health checks and inspect the threshold for HTTP failures.

![Kong upstream form with nested health check thresholds](docs/gallery/health-checks.png)

**Target health** · Check which checkout servers Kong can send traffic to. One target has been marked unhealthy for this example.

![Checkout upstream with four healthy targets and one unhealthy target](docs/gallery/target-health.png)

## Compatibility

The [live test suite](test/live.js) runs against disposable Docker containers. These are the exact images checked for this release.

| Gateway | Database | Verified behavior |
| --- | --- | --- |
| Kong OSS 3.9.5 | PostgreSQL 16 | Reads, create/update/delete, tags, relationships, credentials, target weights, snapshot restore, Chromium service and plugin workflow |
| Kong OSS 3.9.5 hybrid control plane | PostgreSQL 16 | Same writes and snapshot restore, Chromium service and plugin workflow. A control plane reports no target health |
| Kong Gateway 3.10.0.23, 3.14.0.21 without a license | PostgreSQL 16 | Same writes and snapshot restore in the default workspace, Chromium service and plugin workflow |
| Kong Gateway 3.10.0.23, 3.14.0.21, 3.15.0.11, 3.16.0.5 | DB-less | Status, core collections, cursor pagination, entity and plugin schemas, target health and read-only enforcement |

DB-less gateways are read-only in this console. In a hybrid deployment, connect to the control plane. Data planes do not serve an Admin API. Enterprise write operations require a writable Admin API and appropriate permissions. Without a license, Kong Gateway 3.15 and later refuse every write, and the console shows Kong’s message. Features that need a license have not been tested end to end. These include named workspaces, consumer groups, RBAC and all writes on 3.15 or later. Konnect and Kong 1.x/2.x are outside this release’s scope. Check [Kong's release policy](https://developer.konghq.com/gateway/version-support-policy/) and [changelog](https://developer.konghq.com/gateway/changelog/) when selecting a gateway.

## Connecting to protected gateways

See [Admin API authentication](docs/admin-auth.md) for direct access, API key, Basic, signed HS256 and RS256 JWTs, an Admin Token or a static Authorization header. Console login and outbound gateway credentials are configured separately.

## Configuration

The server uses HTTP Basic authentication. For network access, terminate HTTPS at a trusted reverse proxy, restrict access to trusted administrators and protect the environment file. Everyone who can sign in can **read sensitive entities and export snapshots**. Read-only access blocks writes. It does not mask data.

After 20 failed sign-ins from one address within a minute, the console rejects every signed-in request from it until that minute ends. Behind a reverse proxy every client shares the proxy's address, so set `KONGA_TRUST_PROXY` to that address to limit each client separately. With Compose, that is usually the Docker network gateway. Make sure the proxy sets or appends `X-Forwarded-For`.

| Variable | Purpose |
| --- | --- |
| `KONGA_PASSWORD` | Password for the default admin account |
| `KONGA_USERS` | Optional JSON array of accounts replacing the default admin. Each has `username`, `password` and optional boolean `readOnly` |
| `KONG_ADMIN_URL` | Gateway Admin API URL, including any reverse proxy prefix |
| `KONG_ADMIN_AUTH_TYPE` | `default`, `key_auth`, `basic_auth` or `jwt`. See [credentials for each type](docs/admin-auth.md) |
| `KONG_ADMIN_TOKEN` | Optional server-side `Kong-Admin-Token` header |
| `KONG_WORKSPACE` | Optional workspace name or UUID for entity and schema requests |
| `KONGA_NODES` | JSON array replacing the single-gateway settings |
| `KONGA_TRUST_PROXY` | Comma-separated addresses or CIDR ranges of reverse proxies whose `X-Forwarded-For` header is trusted. Unset by default |
| `HOST`, `PORT` | Defaults to `127.0.0.1` and `1337` outside Docker |

When several gateways are configured, choose one before browsing. Links retain the selected gateway via a stable identifier based on its name, URL and workspace. Reordering connections preserves the selection. Renaming, removing or retargeting one invalidates its old links and requests. Every server start also issues a new configuration revision. Old tabs must refresh before writing again, even after a credential-only change. Use session affinity when running multiple instances. Give each connection a distinct name and workspace combination. Bookmark new links after upgrading from the original numeric IDs.

For example, set the following in the Node application's `.env` file. The Compose example passes the single-node variables only. To use JSON settings with Docker, pass them to the container explicitly.

```dotenv
KONGA_NODES='[{"name":"Development","kong_admin_url":"http://127.0.0.1:8001"},{"name":"Staging","kong_admin_url":"https://admin.example.org","workspace":"team-a","readOnly":true}]'
```

Node entries also accept `token`, `kong_api_key` and `authorization` for the Kong admin token, API key and Authorization headers. All console accounts share the configured connection for a given node. Restart the Node process after changing its environment. With Compose, run `docker compose up -d --force-recreate` to apply the new environment.

## API performance

- List views request 25 records and follow opaque offsets only when needed. Selecting a row reuses the returned data. Related records load on demand.
- Identical concurrent GETs share a single request per connection. Entity pages are never retained after completion. The server caches node metadata for 30 seconds and schemas for five minutes. Plugin writes invalidate node metadata. A metadata refresh clears cached schemas when the gateway version, edition, router flavor or plugin inventory changes.
- The overview polls status every ten seconds and refreshes metadata every 30 seconds while visible. Moving to another view stops polling. Snapshot exports start with pages of 100 and reduce the page size for large responses with up to four concurrent workers and wait for all nested targets.
- Browsers cache the hashed JavaScript, style and font files. They revalidate images. The page itself and all API responses are never stored.
- The server uses Node's pooled fetch transport with a 12-second timeout. It rejects redirects and forwards only supported paths and configured gateway credentials.

## Development and verification

```sh
npm run check
npm test
npm run build
npx playwright install chromium --only-shell
npm run test:gateway
```

The last command requires Bash, curl, OpenSSL and Docker. Chromium also exercises nested edits using the upstream and Request Transformer schemas fetched from every gateway in the matrix. Those tests inspect the submitted payload through a test server, so DB-less gateways receive only reads. It bootstraps disposable gateways, runs the browser test on PostgreSQL-backed OSS and removes its containers. To test one DB-less release, run `npm run test:gateway -- kong/kong-gateway:3.16.0.5`. Rebuild after changing the UI. CI also checks Node 24 and 26. Run `bash test/compose.sh` with Docker Compose to exercise the runtime image, authenticated assets, gateway changes and connection errors.

### Refresh the gallery

After building the UI and installing Chromium, run the following command.

```sh
GALLERY_DIR=docs/gallery npm run test:gateway -- kong:3.9.5 postgres
```

The [gallery spec](test/gallery.spec.js) runs separately after the normal tests. It creates temporary storefront data on the disposable gateway, captures four browser views and removes its entries in reverse order.

## Credits

Based on [Konga at c7518ac](https://github.com/pantsel/konga/tree/c7518acae7ec4082a996ffcc5067c6a169606351) by Panagis Tselentis and contributors. Historical credential files and a bundled development certificate and key were removed from this repository’s history, so commit hashes differ from upstream. See [MIT license](LICENSE) and [upstream history](HISTORY.md). [Kong Manager](https://github.com/Kong/kong-manager/tree/bddbcf1cc9554f9cc2bd093f6928219df4ed81cd) was used as a reference for entity operations, node metadata and target health. Inter is distributed under the [SIL Open Font License](public/inter-license.txt).
