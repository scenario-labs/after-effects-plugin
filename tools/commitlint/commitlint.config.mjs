// Single source of truth for commit headers and pull request titles (titles go
// through pr-title.config.mjs, which turns commitlint's default ignores off). CI
// installs commitlint from the lockfile next to this file
// (.github/workflows/pr-name.yml and commitlint.yml); it is a contributor and
// CI tool, and ships in no release. The same check locally, with Node 22.12
// or later:
//
//   npm ci --prefix tools/commitlint --ignore-scripts
//   printf '%s\n' "fix(panel): keep the button in view" \
//     | tools/commitlint/node_modules/.bin/commitlint --config tools/commitlint/pr-title.config.mjs

// U+2014 written as a code point so that this file contains no em dash itself.
const EM_DASH = String.fromCharCode(0x2014);

/** @type {import('@commitlint/types').Plugin} */
const houseRules = {
  rules: {
    // House style: no em dashes anywhere, commit messages and PR titles included.
    "no-em-dash": ({ raw }) => [
      !(raw ?? "").includes(EM_DASH),
      "no em dashes in commit messages or PR titles (house style)",
    ],
  },
};

/** @type {import('@commitlint/types').UserConfig} */
export default {
  extends: ["@commitlint/config-conventional"],
  plugins: [houseRules],
  rules: {
    // Allow longer headers than the 100-character default (same as the sibling repos).
    "header-max-length": [2, "always", 120],
    // Off: long URLs and Co-Authored-By trailers exceed the 100-character default.
    "body-max-line-length": [0, "always", 200],
    "footer-max-line-length": [0, "always", 200],
    // Off: CEP, MCP, CU and model names start many subjects.
    "subject-case": [0],
    // Warn, never fail: a change across the whole repository may have no scope.
    "scope-empty": [1, "never"],
    // The areas of the layout in AGENTS.md.
    "scope-enum": [
      2,
      "always",
      [
        "bridge", // host/: the ExtendScript bridge, its build and its fault build
        "server", // server/: the local MCP server, the tool contract, the generator
        "panel", // panel/: the CEP panel, its adapter, core and page
        "installer", // installer/: the macOS and Windows scripts and their Python helper
        "shared", // shared/: catalog, errors, models, API settings
        "tools", // tools/: package.py, claims.py, sign_panel.py, public_check.py
        "tests", // test harnesses only (fakes, conftest); a test for a product area keeps the product scope
        "live", // tests/live/: the driver for checks against a running After Effects
        "site", // site/: the page and its handbook
        "docs", // README.md, docs/, PRIVACY.md, SECURITY.md
        "spec", // docs/spec/
        "ci", // .github/workflows, .github/dependabot.yml
        "deps", // pins: server/uv.lock, actions, commitlint
        "release", // version fields, CHANGELOG.md
        "repo", // LICENSE, community files, templates, AGENTS.md, .agents/, .claude/, skills-lock.json, editor and lint configs
      ],
    ],
    "no-em-dash": [2, "always"],
  },
};
