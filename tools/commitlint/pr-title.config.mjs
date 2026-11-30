// Pull request titles: the rules of commitlint.config.mjs, with commitlint's
// default ignores turned off. Those ignores let a header shaped like a merge or
// a revert ("Merge branch ...", "Revert ...") pass before any rule runs, the
// no-em-dash rule included. A title becomes the squash commit's header on main,
// so it must pass every rule. Commit histories keep the defaults
// (.github/workflows/commitlint.yml), where merge commits are expected.

import base from "./commitlint.config.mjs";

/** @type {import('@commitlint/types').UserConfig} */
export default { ...base, defaultIgnores: false };
