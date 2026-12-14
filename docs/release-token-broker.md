# Release token broker

The optional broker accepts a signed GitHub Actions OIDC assertion and issues a GitHub App installation token for one repository and operation. It verifies the issuer, audience, signature, and token lifetime, then requires exactly one matching grant. Each grant binds the consumer repository and owner IDs, protected caller branch and workflow path, approved reusable job workflow and exact provider commit, allowed events, App installation, and permissions. The broker also requires GitHub’s signed protected-ref claim and a GitHub-hosted runner. The workflow checks that `main` is protected before entering a write job.

## Operate the broker

Build Rolling Release with `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm build`. Run `node dist/src/broker/server.js` on a supported Node version. The process listens for HTTP on `PORT` (default 8080). Put it behind an HTTPS ingress and restrict direct access to the listener. Set `BROKER_ORIGIN` to the external HTTPS origin. Forward `POST /v1/token/...` unchanged. The issuer, GitHub API and broker exchanges use HTTPS. Exclude authorization headers and token responses from ingress logs and caches.

Provide the following only to the broker process.

- `BROKER_GRANTS` is a JSON array of operator-reviewed grants. Repository owners and workflow callers cannot add their own grants.
- `BROKER_APP_KEY_<appId>` contains the PEM for the GitHub App identified by the numeric ID. Inject it from the hosting platform's secret manager. Use separate Apps and keys for independent publishers. Grant and key changes take effect after replacing or restarting the broker process.

This example authorizes a release proposal for one repository. Replace the illustrative IDs, names, SHA, and filename with verified GitHub values. Use the actual top-level caller filename, including its extension. For a full SHA caller, the nested job references the provider at that same SHA. Also authorize the exact reusable job SHA when a protected branch is used as the consumer ref. Add a new exact grant before updating the caller and remove old grants after old runs are no longer needed. Overlapping grants for the same signed identity and operation deny that exchange.

```json
[
  {
    "operation": "rolling-release/propose",
    "repository": "example/project",
    "repositoryId": "123456",
    "ownerId": "234567",
    "ref": "refs/heads/main",
    "callerWorkflow": "example/project/.github/workflows/rolling-release.yaml@refs/heads/main",
    "jobWorkflow": "lhajoosten/rolling-release/.github/workflows/release-write-oidc.yaml@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "jobSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "events": ["push"],
    "appId": "345678",
    "installationId": "456789",
    "permissions": { "contents": "write", "pull_requests": "write" }
  }
]
```

Add one grant per operation using the same installed Rolling Release App.

| Operation                 | Reusable job workflow       | Events                      | GitHub permissions                  |
| ------------------------- | --------------------------- | --------------------------- | ----------------------------------- |
| `rolling-release/propose` | `release-write-oidc.yaml`   | `push`                      | Contents write, pull requests write |
| `rolling-release/promote` | `release-write-oidc.yaml`   | `push`, `workflow_dispatch` | Contents write, pull requests read  |
| `rolling-release/publish` | `release-publish-oidc.yaml` | `push`, `workflow_dispatch` | Contents write, pull requests read  |
| `rolling-release/refresh` | `release-write-oidc.yaml`   | `push`, `workflow_dispatch` | Contents write, pull requests write |

GitHub's authorization model uses repository permission categories. Promotion and publication both require Contents write. The approved workflow code, verified merge evidence, and consumer rulesets enforce which branch, tag, or release can change. Keep the App's bypass limited to the branches and tags the release flow needs. GitHub expires installation tokens after one hour. Workflows attempt to revoke each token after its operation, and an interrupted runner may leave the token valid until expiry.

Rotate a key by generating a replacement on the same App, updating the broker secret, and validating a test exchange before deleting the old App key. Consumers keep the same bot and workflow settings. To stop new exchanges for a consumer, remove its grants and ensure every broker instance reloads policy. For immediate GitHub-side access removal, suspend or uninstall the App installation or remove the repository from it as appropriate. Confirm interruption handling and the effect on other repositories before changing a shared installation.

## Rehearse on GitHub

Use a disposable consumer with required checks on `main` and App-only writes on `release/next`. Merge the provider candidate through its normal review process so its SHA is in protected provider history. Pin the consumer caller to that candidate and enroll only the disposable repository first.

1. Dispatch a preview with writes paused. Confirm no token exchange or release write occurs.
2. Enable writes and merge an ordinary releasable PR. Verify the bot is the proposal author and the required checks start and pass without workflow approval. Open a fork PR and confirm the read-only checks run without a broker grant or write job.
3. Before any release merge, verify a retry for an unmerged proposal fails without issuing a token or creating a tag. Have a maintainer merge the reviewed proposal. Confirm promotion and publication used the expected App and that the tag and Release point to the exact merge landing.
4. Exercise recovery under the existing rulesets. On the rehearsal broker only, temporarily omit the publish grant while retaining promote. After the approved merge, verify the expected tag exists and publication failed. Restore the grant and dispatch the original PR number from protected `main`. Confirm the tag remains at the reviewed landing, publication succeeds once, and the next proposal refreshes. Repeat the retry and confirm the tag and release are reused.

Save the actual provider SHA, rules, PRs, and workflow run URLs as rehearsal evidence. Existing key-based checks and local fixtures are insufficient evidence for the OIDC path.
