# Connecting to a protected Kong Admin API

Konga Reborn authenticates two separate connections. The browser signs into the console with `KONGA_PASSWORD` or `KONGA_USERS`. The Node server uses the selected gateway’s own credentials for every Admin API request, including discovery, schemas, snapshots and writes. The Overview page shows the configured authentication method. It never needs the upstream username, password, token, API key or signing key in the browser.

Configure the URL of the Admin API or the protected reverse proxy or loopback route that serves it. For a proxy prefix, specify the exact discovery URL, including a trailing slash only if required. Redirects are disabled. Ensure this URL exposes the root endpoint, `/status`, the schema routes and the entity routes. Use HTTPS outside a private local setup. Keep the settings and any mounted credentials out of version control.

## One connection

Set these values in the environment or in the ignored `.env` file. Choose a row and replace the placeholders with your connection settings. The Compose service also accepts these single-connection variables.

| Method | KONG_ADMIN_AUTH_TYPE | Additional settings | Header sent to Kong |
| --- | --- | --- | --- |
| Direct | `default` or unset | None | No authorization header |
| [Kong Key Auth](https://developer.konghq.com/plugins/key-auth/) | `key_auth` | `KONG_ADMIN_API_KEY` | `apikey` |
| [Basic authentication](https://developer.konghq.com/plugins/basic-auth/) | `basic_auth` | `KONG_ADMIN_USERNAME` and `KONG_ADMIN_PASSWORD` | `Authorization: Basic …` |
| [JWT](https://developer.konghq.com/plugins/jwt/) with HS256 | `jwt` | `KONG_ADMIN_JWT_KEY`, `KONG_ADMIN_JWT_ALGORITHM=HS256`, `KONG_ADMIN_JWT_SECRET` | `Authorization: Bearer …` |
| JWT with RS256 | `jwt` | `KONG_ADMIN_JWT_KEY`, `KONG_ADMIN_JWT_ALGORITHM=RS256`, `KONG_ADMIN_JWT_SECRET_FILE` pointing to a private RSA PEM | `Authorization: Bearer …` |

For a Kong Admin Token, set `KONG_ADMIN_TOKEN`. This adds the `Kong-Admin-Token` header and can coexist with proxy authentication. For an existing static header, set `KONG_ADMIN_AUTHORIZATION` to the complete value, including the scheme. Do not combine a static Authorization header with generated Basic or JWT credentials.

For JWT, the key is the Kong JWT credential’s identifier, used as the issuer (`iss`). Konga Reborn signs each outbound request with the configured algorithm. The token’s `nbf` allows one minute of clock skew and `exp` is two minutes after issuance. HS256 uses the literal shared secret. RS256 uses an RSA private key of at least 2048 bits. Register its matching public key with Kong. Both algorithms accept either the secret value or a server-side file path, never both. A file path inside Docker must refer to a file mounted in the container.

For example, with RS256, use a read-only mount in a Compose override file.

```yaml
services:
  console:
    volumes:
      - ./private/admin.pem:/run/secrets/admin.pem:ro
    environment:
      KONG_ADMIN_AUTH_TYPE: jwt
      KONG_ADMIN_JWT_KEY: console
      KONG_ADMIN_JWT_ALGORITHM: RS256
      KONG_ADMIN_JWT_SECRET_FILE: /run/secrets/admin.pem
```

Make the file readable by the container's `node` user. Keep the private directory outside source control. After changing settings, restart the Node process or run `docker compose up -d --force-recreate` for Compose.

## Multiple connections

`KONGA_NODES` replaces all single-connection settings. The JSON array uses Konga’s original connection type names. Supply actual values through your deployment’s protected configuration. String placeholders shown here are literal examples. There is no variable substitution inside the JSON.

```json
[
  {"name":"Local","kong_admin_url":"http://127.0.0.1:8001","type":"default"},
  {"name":"Test","kong_admin_url":"https://api.example.org/admin","type":"key_auth","kong_api_key":"<API key>"},
  {"name":"Stage","kong_admin_url":"https://stage.example.org/admin","type":"basic_auth","username":"<username>","password":"<password>"},
  {"name":"Team","kong_admin_url":"https://team.example.org/admin","type":"jwt","jwt_algorithm":"HS256","jwt_key":"console","jwt_secret_file":"/run/secrets/team"},
  {"name":"Production","kong_admin_url":"https://prod.example.org/admin","type":"jwt","jwt_algorithm":"RS256","jwt_key":"console","jwt_secret_file":"/run/secrets/admin.pem","workspace":"payments","readOnly":true}
]
```

The corresponding JSON settings for optional headers are `token`, `kong_api_key` and `authorization`. The inline alternative to `jwt_secret_file` is `jwt_secret`. Every console account shares the upstream identity configured on each node. To add a connection in Docker, pass the JSON variable explicitly and mount any referenced files. The shipped Compose file provides single-connection settings by default.
