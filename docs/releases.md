# Packages and releases

The [CI workflow](../.github/workflows/ci.yml) runs for pull requests, merge queue entries, pushes to main, version tags and manual runs. It checks Node 24 and 26, builds the console, runs browser and Kong integration tests, tests the Compose image on amd64 and arm64 machines, rehearses publishing it to a temporary registry and installs the npm archive in a clean directory. Download the `konga-reborn-npm` workflow artifact to inspect a candidate for seven days. For local verification see [Build from source](build.md).

## Install after publication

Choose a version listed in the repository’s [packages](https://github.com/jeremyjpj0916?tab=packages). The examples use the stable channel `latest`. Prereleases use `next`. Pin the full version for repeatable deployments. Prepare an environment file as described in [Build from source](build.md#2-configure-the-console).

### GitHub Packages with npm

Follow [GitHub's npm authentication instructions](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry). Use a classic personal access token with read access to the package when prompted for a password. Keep credentials out of the checkout.

```sh
npm login --scope=@jeremyjpj0916 --auth-type=legacy --registry=https://npm.pkg.github.com
npm install --global @jeremyjpj0916/konga-reborn@latest
konga-reborn
```

The installed CLI needs Node 24 or 26 and reads exported environment variables. Set `KONGA_PASSWORD`, `KONG_ADMIN_URL` and any [gateway authentication variables](admin-auth.md) in the process environment before launching it. The source checkout's `npm start` command also loads a local `.env` file.

### GitHub Container Registry

From version 1.0.1 the image supports Linux on amd64 (Intel and AMD) and arm64 (Apple silicon, AWS Graviton and 64-bit Raspberry Pi), and Docker picks the matching one. Version 1.0.0 is amd64 only. For restricted packages, [sign in to GHCR](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) first. Use a Docker-compatible environment file and an Admin URL reachable from the container.

```sh
docker run --rm --env-file .env --add-host host.docker.internal:host-gateway \
  -p 127.0.0.1:1337:1337 ghcr.io/jeremyjpj0916/konga-reborn:latest
```

## Publish as a maintainer

1. Choose a new version. Stable releases use `X.Y.Z`. Prereleases use `X.Y.Z-alpha.N`, `X.Y.Z-beta.N` or `X.Y.Z-rc.N`. Use `npm version <version> --no-git-tag-version` to update both package files. Update the release documentation and merge the change to main after CI passes.
2. From a clean, up-to-date checkout of main, create and push the corresponding tag. These commands initiate publication.

   ```sh
   git switch main
   git pull --ff-only
   tag="v$(node -p 'require("./package.json").version')"
   git tag -a "$tag" -m "Konga Reborn $tag"
   git push origin "refs/tags/$tag"
   ```

3. Follow the [Actions run](https://github.com/jeremyjpj0916/KongaReborn/actions/workflows/ci.yml). The tag must match the package version and its commit must be on main. Both test jobs, the arm64 image job and the publishing rehearsal must pass. The publish jobs use the repository's built-in workflow token with package write permission. They publish the tested npm archive and Docker image independently, with the exact version and either `next` for prereleases or `latest` for stable releases. The image also gets one tag per processor type, such as `1.0.1-arm64`, which the shared tags point to. Publish one version at a time. Each registry queues its jobs and rejects an older version when a newer tag for the same channel is already reachable from main, even if that newer tag failed its own checks. Complete or repair a release before tagging the next one.
4. Confirm both packages and their visibility in GitHub. A public repository does not guarantee public package visibility. Review [package access settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) after the first publish. If one publish job fails, address the permissions or registry error and rerun only the failed job while its artifact is available. Do not move a released tag or republish an existing npm version.

Pull requests and manual runs do not publish. To enforce CI before merging, require `test (24)`, `test (26)`, `image-arm64` and `rehearse` in the main branch ruleset. Restrict creation of release tags to maintainers.
