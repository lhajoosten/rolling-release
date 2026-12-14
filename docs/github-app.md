# Hosted Rolling Release GitHub App

Install the Rolling Release GitHub App on a repository to let the app receive merged PR events and create release proposals, tags and GitHub Releases. This mode supports repositories with `"publishImage": false` in `.rolling-release/config.json`. Consumers whose reviewed proposals include GHCR publication use the existing release workflow.

## Run the App

1. Build Rolling Release from a reviewed provider commit with `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm build`. Run `node dist/src/app/server.js` in one Node process with a persistent writable volume for its SQLite database.
2. Expose `POST /github/webhook` through HTTPS to GitHub. Forward the request body and GitHub signature headers unchanged. The service listens on `PORT` (default 8080).
3. In the GitHub App settings, set that webhook URL, enable SSL verification, subscribe to **Pull requests**, and set a webhook secret. Grant Contents and Pull requests read and write permissions. Install on selected repositories and keep any bypass limited to the required proposal branches and release tag rules.
4. Configure the service with these settings.

| Setting                      | Value                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `RELEASE_APP_ID`             | Numeric GitHub App ID                                                                                                             |
| `RELEASE_APP_PRIVATE_KEY`    | App PEM provided by the host's secret manager                                                                                     |
| `RELEASE_APP_WEBHOOK_SECRET` | Webhook secret provided by the host's secret manager                                                                              |
| `ROLLING_RELEASE_BOT`        | The GitHub App bot login including `[bot]`                                                                                        |
| `RELEASE_APP_PRODUCER_SHA`   | Full commit SHA of the built provider runtime                                                                                     |
| `RELEASE_APP_PRODUCERS`      | Absolute read-only directory containing any older approved provider checkouts, each built in a subdirectory named by its full SHA |
| `RELEASE_APP_REPOSITORY_IDS` | Comma-separated numeric repository IDs enrolled with this service                                                                 |
| `RELEASE_APP_DB`             | Absolute path to the persistent SQLite file                                                                                       |

The installation and enrollment both constrain access. Enroll a repository once its legacy writer is paused. The App checks the signed event, then uses GitHub API evidence to verify protected `main` and the exact merge before issuing a write token. It reads consumer source as Git data. A human merge of the App's release proposal authorizes publication.

Keep the provider checkout and its dependencies read-only to the service. When upgrading, keep the built runtime for any open proposal in the producer directory so it can be verified under the revision that generated it. Keep the proposal-check caller pinned to a reviewed provider revision that recognizes the recorded producer.

## Move a consumer to the App

- Keep the same installed App identity so an open proposal and the repository rulesets keep recognizing the writer. Compare the legacy read-only preview and the existing release boundary before switching.
- Pause the legacy writer. Keep the PR check with its existing workflow and job names so required checks retain their identity. Remove its release writer and the unused push and dispatch triggers in a reviewed change.
- Confirm the repository has `"publishImage": false` and either a stable tag or a reviewed `startSha` in `.rolling-release/config.json`. If an existing proposal requests an image, finish that release using the legacy writer before switching.
- Enroll the repository ID at the App host, then verify proposal and publication. Remove the consumer's old App private key secret after verification. To roll back, remove the repository ID from the service, restart it, then restore the previous writer.

For key rotation, generate another private key on the same GitHub App, update the host secret, restart and verify a release operation before removing the old key. To revoke access, remove the enrollment and restart the service. For immediate GitHub-side revocation, remove the repository from the installation. Installation tokens are scoped to one repository and revoked when each operation completes.

## Rehearse on GitHub

1. Keep the existing rulesets and PR checks. Merge a releasable ordinary PR. Confirm the App opens `release/next` and that the required checks pass without workflow approval. Confirm an unmerged PR does not cause a release write.
2. Have a maintainer merge the reviewed proposal. Confirm that the App tags the exact landing and publishes one GitHub Release with the reviewed notes. Check the subsequent proposal refresh.
3. Exercise interruption and retry under the same protections. Keep the tag after an interrupted publication, restore the service and redeliver the original `pull_request.closed` event from the App's **Advanced → Recent deliveries** page. The current tag and Release are verified before any missing writes. Repeated delivery should reuse them.
4. Record the provider SHA, rules, proposal and landing, tag, release and observed delivery IDs. Local tests establish the routing and retry contracts, while the hosted run establishes the actual App attribution and required-check behavior.

The service acknowledges a valid webhook after persisting its merge job. If a webhook could not reach the service, use GitHub's redelivery UI. If processing fails after acceptance, inspect the service log for the delivery ID, correct the failure, and redeliver that same event. Keep the SQLite volume across restarts. GitHub's redelivery UI has a limited retention period, so investigate failed deliveries promptly.
