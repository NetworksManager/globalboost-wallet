# Mirrors on GitLab and Bitbucket

This repository on GitHub is where changes are made. Two copies follow it by themselves, and
each builds installers of its own:

| Mirror | Address |
|---|---|
| GitLab | <https://gitlab.com/globalboost-group/globalboost-wallet> |
| Bitbucket | <https://bitbucket.org/globalboost/globalboost-wallet> |

After every push to `main` and every new tag, the workflow **Mirror to GitLab and Bitbucket**
(`.github/workflows/mirror.yml`) copies `main` and the tags to both. It only runs `git fetch`
and `git push` (`tools/mirror/push.sh`).

When a version tag such as `v0.2.1` arrives, GitLab and Bitbucket each build the Windows and
Linux installers with their own pipelines (`.gitlab-ci.yml`, `bitbucket-pipelines.yml`).

**The node and the miner are never compiled or started on GitHub, GitLab or Bitbucket.** All
three only download the ready-made programs recorded in `src-tauri/binaries/READY_MADE.json`,
check them against the recorded SHA-256 and copy them into the installers
([RELEASING.md](RELEASING.md#the-built-in-node-and-miner)). All three hosts act against
accounts that mine on their runners, so keep it that way.

## Set up once

### 1. Tokens for the copying

The workflow needs a token for each mirror. Without one, that mirror is skipped and the run
still succeeds.

1. **GitLab.** Signed in as the account that owns the group, open your avatar >
   **Edit profile > Access tokens** and add a personal access token with the scope
   **write_repository**. (On gitlab.com, project access tokens need a paid plan. A personal
   token also means the installer pipelines run as your own, verified account.)
2. **Bitbucket.** In the repository, open **Repository settings > Access tokens** and create
   a token with **Repositories: Write**.
3. **GitHub.** In this repository, open **Settings > Secrets and variables > Actions >
   New repository secret** and add:

   | Secret | Value |
   |---|---|
   | `GITLAB_MIRROR_TOKEN` | the GitLab token |
   | `BITBUCKET_MIRROR_TOKEN` | the Bitbucket token |

   Paste each token only there. Do not put it in a file, a commit, an issue or a chat.

Tokens expire (GitLab's after a year at most). When a mirror stops with "could not read the
mirror", make a new token and replace the secret.

### 2. Pipelines on the mirrors

* **GitLab.** Pipelines must be switched on (**Settings > General > Visibility, project
  features, permissions > CI/CD**), and GitLab only lends its runners to an account that has
  passed its identity check. If a pipeline fails within seconds with no log, open it: GitLab
  shows what it wants, usually a phone number or a card to verify the account.
* **Bitbucket.** Pipelines must be switched on (**Repository settings > Pipelines >
  Settings**). To publish to Downloads from a pipeline, the repository variable
  `BITBUCKET_DOWNLOADS_TOKEN` (secured; a repository access token with **Repositories:
  Write**) must be set under **Repository settings > Repository variables**.

### 3. The first run

The mirrors' `main` branches were last updated from Bitbucket and hold commits this
repository does not have (the earlier Bitbucket pipelines and the 0.1.0 download notes). The
workflow does not overwrite that by itself: its first run fails for each mirror and says why.

To switch a mirror over, open **Actions > Mirror to GitLab and Bitbucket > Run workflow**, tick
**replace main**, and run it. For each mirror whose `main` holds other commits, the old `main`
is first kept there as a branch named `before-github-<date>`, and only then is `main` pointed
at this repository's `main`. Nothing is lost, and you only need to do this once.

On Bitbucket, a branch restriction that forbids rewriting history on `main` stops this step.
Lift it for the run, or delete the restriction.

## Installers on the mirrors

| | Bitbucket | GitLab |
|---|---|---|
| Built | Windows `*-setup.exe`; Linux `.deb`, `.rpm`, `.AppImage` | the same |
| A version tag arrives | builds them, then waits at **Publish to Downloads** | builds them |
| By hand | **Pipelines > Run pipeline**, a branch, **custom: installers** | **Build > Pipelines > New pipeline**, a branch |
| Where they are | the pipeline's **Artifacts** tab; after Publish, the **Downloads** page | the **checksums** job's artifacts, for 30 days |
| A push to `main` | starts nothing | starts nothing |

Both run the same scripts (`tools/pipelines/`) on a plain `ubuntu:24.04` image. The Windows
installer is cross-built on Linux with cargo-xwin. The macOS app and the Windows `.msi` need
macOS and Windows machines, so they come only from the GitHub release.

* **A release.** Tag on GitHub as usual ([RELEASING.md](RELEASING.md#cutting-a-release)). The
  tag is copied to both mirrors and each starts building. On Bitbucket, check the installers
  in the Artifacts tab, then press **Run** on **Publish to Downloads**. It never replaces a
  file that is already there.
* **Without a tag.** Run the pipeline by hand as in the table. On Bitbucket,
  **custom: installers-and-publish** adds the Publish step and names the files after the
  version in the app. This is how to build a version whose tag was made before the mirrors
  had these pipelines (`v0.2.0`): run it on `main` while `main` is still at that version.
* **The same name, different files.** An installer built on a mirror has the same file name
  as the one in the GitHub release, but it is a separate build with its own SHA-256. Check a
  download against the `SHA256SUMS.txt` from the place you downloaded it.
* **The checks** (TypeScript, accessibility, Rust, minimum Rust version) run on GitHub for
  every change. On the mirrors they run for a pull or merge request, or by hand: Bitbucket
  **custom: checks**; on GitLab press play on the `check:` jobs of a pipeline you started.
* **If GitHub cannot be reached.** The node and miner zips are fetched from the address in
  `READY_MADE.json`, which is a GitHub release. Bitbucket also looks for the same file names
  in its own **Downloads**, so uploading the two `sidecars-<target>.zip` files there keeps
  its builds working. On GitLab, set the CI/CD variable `READY_MADE_FALLBACKS` to one or more
  `https` folder addresses that hold them. Wherever a zip comes from, it must match the
  recorded SHA-256.
* **Build minutes.** A full set of installers takes roughly an hour of runner time on each
  mirror. GitLab's Free tier has 400 compute minutes a month and Bitbucket's free plan 50
  build minutes, so on Bitbucket's free plan use your own runner
  (**custom: installers-self-hosted**) or a paid plan.

## What the copying never does

* It never deletes a branch or a tag on a mirror. Branches that exist only there
  (`gitlab-ci`, `master`, `before-github-...`) stay.
* It never changes a tag that already exists on a mirror. If the same tag points somewhere
  else there, the run says so and leaves it.
* It never moves `main` backwards or rewrites it, except in the run you start by hand with
  **replace main** ticked.
* It copies `main` and tags only. Other branches of this repository are not copied.
* It never starts a GitLab pipeline from an older commit. Commits from before these
  pipelines (the `v0.2.0` tag, and the old `main` kept as `before-github-<date>`) carry a
  `.gitlab-ci.yml` with jobs that compile and run the node and the miner. Pushes to GitLab
  therefore carry the push option `ci.skip`, except for a tag whose commit holds
  `tools/pipelines/build-installers.sh`. Do not start a pipeline by hand on those older
  branches or tags either.

The pipelines the mirrors had before (Bitbucket's checks on every push to `main`, its
"Copy to GitLab" step, and the pipelines that compiled GlobalBoost Core on your own runner)
are not carried over. GitHub now checks every change and copies to both mirrors, and the node
and miner come from the one record. The old files stay on the `before-github-<date>` branch.

## Settings

Optional repository variables on GitHub (**Settings > Secrets and variables > Actions >
Variables**):

| Variable | Default | Meaning |
|---|---|---|
| `GITLAB_MIRROR_PROJECT` | `globalboost-group/globalboost-wallet` | group and project on gitlab.com |
| `GITLAB_MIRROR_USER` | `oauth2` | user name sent with the GitLab token |
| `BITBUCKET_MIRROR_PROJECT` | `globalboost/globalboost-wallet` | workspace and repository on bitbucket.org |
| `BITBUCKET_MIRROR_USER` | `x-token-auth` | user name sent with the token. For an Atlassian API token, use your Bitbucket user name |

To stop mirroring to one place, delete its secret. To stop altogether, disable the workflow
under **Actions**.

## Testing

* `bash tools/mirror/test/push.sh` runs the copying script against throwaway repositories on
  your computer: a new mirror, one that is behind, one whose `main` holds other commits (with
  and without **replace main**), tags that differ, the push option and which tags go without
  it, and signing in. The workflow runs it before every copy.
* `bash tools/sidecars/test/ready-made.sh` covers how the pipelines fetch the node and miner
  (`ready-made.sh get`): the recorded address, a fallback, a wrong file, nothing recorded.
* The installer scripts can be run on an Ubuntu 24.04 computer the same way the pipelines
  run them: `bash tools/pipelines/build-installers.sh linux` (with `SKIP_SETUP=1` if the
  build tools are already installed).
