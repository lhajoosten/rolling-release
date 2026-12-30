export default {
  title: "Rolling Release",
  base: "/rolling-release/",
  description: "Deterministic PR-based releases and the V2 read-only baseline",
  srcExclude: [
    "adr/**",
    "engineering/**",
    "rfc/**",
    "spec/77-release-export.md",
    "spec/78-release-candidates.md",
  ],
  themeConfig: {
    nav: [
      { text: "V2 M0", link: "/v2/baseline-evidence" },
      { text: "Setup", link: "/consumer-setup" },
      { text: "Operations", link: "/release-workflow" },
      { text: "Release contract", link: "/spec/186-release-cycle" },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/lhajoosten/rolling-release" }],
  },
};
