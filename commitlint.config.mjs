export default {
  extends: ["./commitlint.base.config.mjs"],
  rules: {
    // V2 requires a meaningful component or domain scope on every commit subject.
    "scope-empty": [2, "never"],
  },
};
