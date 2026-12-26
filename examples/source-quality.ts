import { defineWorkflow, pullRequest, setup } from "@tanstack-source/ci";

export default defineWorkflow("rolling-release-quality", {
  on: [pullRequest({ branches: ["main"] })],
}).job("verify", {
  egress: ["nodejs.org", "registry.npmjs.org"],
  steps: [
    setup.node({ version: "26.15.1" }),
    setup.pnpm(),
    { name: "Install", run: "pnpm install --frozen-lockfile" },
    {
      name: "Verify",
      run: "pnpm verify",
    },
  ],
});
