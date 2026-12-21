# Governance

`@axiumine/koa-utils` is a project with two maintainers under the Axiumine GitHub organization. This page says how decisions are made, who holds which role, and how the project keeps going if a maintainer cannot.

## How decisions are made

The project uses a maintainer-led model: the two maintainers decide scope, design, merging and releasing. If they do not agree, Giovanni Manzoni makes the final call.

- Day-to-day changes are decided in the pull request or issue where they are proposed. A maintainer merges when the [contribution requirements](CONTRIBUTING.md#requirements-for-acceptable-contributions) are met.
- Larger or breaking changes start as an issue. Breaking changes ship only in a major version and are recorded in [CHANGELOG.md](CHANGELOG.md) (a `### Breaking` section).
- The direction for the next year is in [ROADMAP.md](ROADMAP.md). Items there are intentions, not promises.
- A disagreement is settled by the maintainers after the discussion on the issue. The reasoning is written on that issue. The license (AGPL-3.0-or-later) lets anyone fork the project, so a disagreement the maintainers settle against you never locks you out.
- Conduct problems follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Roles and responsibilities

| Role | Who | Responsibilities |
|---|---|---|
| Maintainers | Giovanni Manzoni ([@giovannimanzoni](https://github.com/giovannimanzoni)) and Vincenzo Favara ([@vivi7](https://github.com/vivi7)), both owners of the Axiumine GitHub organization and of the `axiumine` npm organization | Triage issues and pull requests. Review and merge. Decide scope and breaking changes. Cut, sign and publish releases. Run the vulnerability response in [SECURITY.md](SECURITY.md). Decide when a superseded version is deprecated on npm. Enforce the Code of Conduct. Keep the documentation in step with the code. |
| Contributor | Anyone who opens an issue or pull request | Follow [CONTRIBUTING.md](CONTRIBUTING.md) and the Code of Conduct. |
| Security reporter | Anyone who reports a vulnerability | Report privately as described in [SECURITY.md](SECURITY.md). Is credited unless they ask not to be. |

`CODEOWNERS` lists both maintainers as owners of every path; a review from either one satisfies the code-owner review rule.

## Continuity

The project must be able to continue, with minimal interruption, if one maintainer dies, is incapacitated, or is unwilling or unable to continue. The other maintainer must be able to create and close issues, accept changes and release a version within a week of the loss being confirmed.

| Capability | Held by | How a successor uses it |
|---|---|---|
| Create and close issues, merge pull requests, push tags, change repository settings | Both maintainers, as the two owners of the Axiumine GitHub organization (the organization requires two-factor authentication) | Sign in to GitHub as an organization owner. No credential of the other maintainer is needed. |
| Publish to npm as `@axiumine/koa-utils` | The GitHub Actions release workflow (`.github/workflows/release.yml`, npm trusted publishing with provenance, no stored token), which a repository admin starts by publishing a GitHub release | Publish a GitHub release for a signed tag on `main`, then approve the `npm-publish` deployment. The required reviewers of that environment are the two maintainers, so either can approve. `npm publish` from a tagged checkout (`yarn upload`) stays available as a fallback to an npm account with write access to the package. |
| Change the npm package settings: the trusted publisher binding, package access, members of the `axiumine` npm organization | Both maintainers, as the two owners of the `axiumine` npm organization | Sign in to npmjs.com as an owner of the organization. No credential of the other maintainer is needed. An owner can grant their own account write access to the package for `yarn upload`. The trusted publisher values are in [.github/CLAUDE.md](.github/CLAUDE.md) (release pipeline section). |
| Sign release tags | Giovanni Manzoni's SSH signing key | The other maintainer, or a successor, signs with their own key and records its fingerprint in [docs/verify-release.md](docs/verify-release.md) in the same commit as the first tag they sign. Old tags stay verifiable with the old key. |
| Quality gates | Repository files and GitHub Actions | Tests, 100% coverage, ESLint, Prettier and Semgrep run in CI from files in the repository, on self-hosted runners (the pool and the `app1` runner) operated by Giovanni Manzoni (see the known gap below). The release and Scorecard workflows run on GitHub-hosted runners. The local pre-commit Qodana step needs a Qodana token (`QODANA_TOKEN` in `.env`, see `.env.example`); whoever lacks one creates their own in their Qodana Cloud account. |
| Legal rights | License and CLA | AGPL-3.0-or-later from 9.0.0 (GPL-3.0-or-later up to 8.1.0). Copyright stays with the contributors, who license it to the Maintainer defined in the [CLA](CLA.md): Giovanni Manzoni, and whoever takes over the maintenance from him, who receives those licenses with the role. Anyone may continue the project as a fork under the same license, with no assignment needed. |

**Known gap, CI runners.** The test, Qodana, Semgrep and mutation workflows run on self-hosted runners that belong to the Axiumine organization and are operated by Giovanni Manzoni: the tests, the dependency audit and the leak check on the `app1` runner, Qodana, Semgrep, Trivy and mutation testing on the pool with the labels `self-hosted`, `Linux` and `X64`. If those machines go away, the required check `Test coverage` and the `qodana.yml` run that the release workflow demands stop reporting, and pull requests cannot merge. An organization owner can register new runners with the label `app1` or with the labels `self-hosted`, `Linux` and `X64`, or change the `runs-on` line of those workflows to a GitHub-hosted label such as `ubuntu-24.04`, which is how they ran before the move.

Steps for the remaining maintainer, or a successor, in order:

1. Sign in to GitHub as an owner of the `Axiumine` organization. Confirm the loss of the other maintainer in an issue so the record is public.
2. Read [REPO.md](REPO.md) section 7 (versioning and release), [CLAUDE.md](CLAUDE.md) (the repository rules) and [.github/CLAUDE.md](.github/CLAUDE.md) (CI, release pipeline and deprecation rules).
3. Triage open issues. Merge pending pull requests that meet [CONTRIBUTING.md](CONTRIBUTING.md).
4. To release: bump `version` in `package.json`, update `CHANGELOG.md` and the "Current version" line in `docs/code/README.md` and in `REPO.md`, tag with a signed tag, then publish a GitHub release for it and approve the `npm-publish` deployment (see the table above).
5. To publish a fix for a vulnerability, follow the response process in [SECURITY.md](SECURITY.md#what-to-expect) and its [coordinated disclosure](SECURITY.md#coordinated-disclosure) rules.

## Bus factor

The bus factor is 1: apart from the dependency updates of Dependabot, every commit that is not a merge has the same author, and the second maintainer appears in the history with merge commits only. The measures that limit the damage are the 100% per-file test coverage gate, the same-commit documentation rule, the written release procedure in `REPO.md`, the second maintainer (an owner of the GitHub organization and of the npm organization, and a required reviewer of the `npm-publish` environment), and the open license. No publishing right rests on one person's accounts alone. Having more than one person write changes is listed in [ROADMAP.md](ROADMAP.md). The OpenSSF Best Practices criterion `bus_factor` (a SHOULD at silver level) is therefore not met, and this paragraph is the justification.
