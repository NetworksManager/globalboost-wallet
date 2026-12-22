# Mirrors on GitLab and Bitbucket

This repository on GitHub is where changes are made. Two copies follow it by themselves:

| Mirror | Address |
|---|---|
| GitLab | <https://gitlab.com/globalboost-group/globalboost-wallet> |
| Bitbucket | <https://bitbucket.org/globalboost/globalboost-wallet> |

After every push to `main` and every new tag, the workflow **Mirror to GitLab and Bitbucket**
(`.github/workflows/mirror.yml`) copies `main` and the tags to both. It only runs `git fetch`
and `git push` (`tools/mirror/push.sh`). Nothing is built, and the node and the miner are never
compiled or started.

## Set up once

The workflow needs a token for each mirror. Without one, that mirror is skipped and the run
still succeeds.

1. **GitLab.** In the GitLab project, open **Settings > Access tokens** and add a token with
   the role **Maintainer** and the scope **write_repository**. (A personal access token with
   **write_repository** from an account that may push to the project works too.)
2. **Bitbucket.** In the Bitbucket repository, open **Repository settings > Access tokens** and
   create a token with **Repositories: Write**.
3. **GitHub.** In this repository, open **Settings > Secrets and variables > Actions >
   New repository secret** and add:

   | Secret | Value |
   |---|---|
   | `GITLAB_MIRROR_TOKEN` | the GitLab token |
   | `BITBUCKET_MIRROR_TOKEN` | the Bitbucket token |

   Paste each token only there. Do not put it in a file, a commit, an issue or a chat.

Tokens expire. When a mirror stops with "could not read the mirror", make a new token and
replace the secret.

## The first run

The mirrors' `main` branches were last updated from Bitbucket and hold commits this
repository does not have (the Bitbucket pipelines and the 0.1.0 download notes). The workflow
does not overwrite that by itself: its first run fails for each mirror and says why.

To switch a mirror over, open **Actions > Mirror to GitLab and Bitbucket > Run workflow**, tick
**replace main**, and run it. For each mirror whose `main` holds other commits, the old `main`
is first kept there as a branch named `before-github-<date>`, and only then is `main` pointed
at this repository's `main`. Nothing is lost, and you only need to do this once.

On Bitbucket, a branch restriction that forbids rewriting history on `main` stops this step.
Lift it for the run, or delete the restriction.

## What it never does

* It never deletes a branch or a tag on a mirror. Branches that exist only there
  (`gitlab-ci`, `master`, `before-github-...`) stay.
* It never changes a tag that already exists on a mirror. If the same tag points somewhere
  else there, the run says so and leaves it.
* It never moves `main` backwards or rewrites it, except in the run you start by hand with
  **replace main** ticked.
* It does not start GitLab pipelines. Pushes to GitLab carry the push option `ci.skip`,
  because `.gitlab-ci.yml` has jobs that build and run the node and the miner. A pipeline can
  still be started by hand in GitLab.
* It copies `main` and tags only. Other branches of this repository are not copied.

Bitbucket runs its own pipelines only when `main` holds a `bitbucket-pipelines.yml`. This
repository has none, so after the switch a push to Bitbucket starts nothing there. The old
pipeline file stays on the `before-github-<date>` branch.

## Settings

Optional repository variables (**Settings > Secrets and variables > Actions > Variables**):

| Variable | Default | Meaning |
|---|---|---|
| `GITLAB_MIRROR_PROJECT` | `globalboost-group/globalboost-wallet` | group and project on gitlab.com |
| `GITLAB_MIRROR_USER` | `oauth2` | user name sent with the GitLab token |
| `BITBUCKET_MIRROR_PROJECT` | `globalboost/globalboost-wallet` | workspace and repository on bitbucket.org |
| `BITBUCKET_MIRROR_USER` | `x-token-auth` | user name sent with the token. For an Atlassian API token, use your Bitbucket user name |

To stop mirroring to one place, delete its secret. To stop altogether, disable the workflow
under **Actions**.

## Testing

`bash tools/mirror/test/push.sh` runs the copying script against throwaway repositories on
your computer: a new mirror, one that is behind, one whose `main` holds other commits (with
and without **replace main**), tags that differ, the push option, and signing in. The
workflow runs it before every copy.
