# Build Konga Reborn from source

Choose a Node build for local development or a Docker build for a self-contained runtime. Both compile the Vue UI and serve it through the Node server. Building does not require a gateway, a Konga database, or access to GitHub Packages. To manage a gateway, you need network access to its Kong 3.x Admin API.

## 1. Get the source

Install Git. For the Node build use Node.js 24 or 26 with npm. The Docker build needs Docker Engine and Docker Compose v2. Commands below use a POSIX shell.

```sh
git clone https://github.com/jeremyjpj0916/KongaReborn.git
cd KongaReborn
cp .env.example .env
```

To reproduce a release, check out its published Git tag before copying the example environment file. Use a fresh checkout to avoid overwriting an existing configuration.

## 2. Configure the console

Edit the ignored `.env` file before starting either runtime.

- Set `KONGA_PASSWORD` to a unique password of at least 12 characters. The default console username is `admin`.
- For a native Node process on the gateway host, use `KONG_ADMIN_URL=http://127.0.0.1:8001` if the Admin API listens there.
- For Docker, replace the example URL. Container loopback refers to the console itself. Use the Kong service name on a shared network, or `http://host.docker.internal:8001` when the host listener is reachable from the container. Keep the Admin API private.
- For protected gateways follow the [authentication guide](admin-auth.md). Console login and upstream credentials are configured separately.

## 3A. Build and start with Node

```sh
node --version
npm --version
npm ci --ignore-scripts
npm run build
npm start
```

`npm ci` installs the locked dependency tree, including build tools. Keep development dependencies installed until the build finishes. `npm run build` writes the production frontend to `dist/`. The server reads `.env` at startup. Rebuild for frontend changes and restart for server or environment changes. Stop the server with Ctrl+C.

## 3B. Build and start with Docker

From the repository root, run the following instead of the Node commands.

```sh
docker compose build console
docker compose up -d --no-build console
docker compose logs --tail=30 console
```

The multi-stage Dockerfile uses Node 26, builds the UI and removes development dependencies. Compose binds the console to host loopback. Run `docker compose up -d --build --force-recreate console` after code or environment changes. Stop and remove the console with `docker compose down`.

## 4. Verify the result

Open [localhost:1337](http://127.0.0.1:1337), sign in, select a gateway if prompted, and check the displayed version, workspace and status. A command-line check prompts for the console password and lists connections without contacting Kong.

```sh
curl --fail --user admin http://127.0.0.1:1337/api/nodes
```

If login succeeds but Overview cannot connect, check gateway reachability from the runtime and the [configured authentication mode](admin-auth.md). If assets are missing after a Node build, verify that `dist/index.html` exists and rerun `npm run build` from the repository root.

## 5. Run the CI checks locally

Use a Node checkout with the development dependencies installed. For the full suite, install Bash, curl, OpenSSL, Docker, and Docker Compose 2.24.4 or later for the test override file.

```sh
node scripts/release.js
npm run check
npm test
npm run build
npx playwright install chromium --only-shell
npm run test:gateway
bash test/compose.sh
bash test/package.sh "$(mktemp -d)"
```

The gateway suite creates disposable containers and a temporary PostgreSQL database. It runs Chromium against the built UI and exercises writes on isolated Kong OSS, followed by read-only checks on DB-less gateways. The Compose test builds a separate image and verifies both gateway switching and downtime. The package test performs an npm publish dry run, installs a local archive, starts the installed CLI and checks authenticated assets and the API. None of these commands publishes a release.

See the [release guide](releases.md) to install a published build or prepare a release.
