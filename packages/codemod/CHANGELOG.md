# @veneer-ts/codemod

## 0.1.1

### Patch Changes

- @veneer-ts/compiler@0.1.1
  - @veneer-ts/ssr@0.1.1

## 0.1.0

### Minor Changes

- 7ed002b: The `veneer` CLI has two new commands. `veneer add` copies the source of a Veneer item into your
  Ember app, as the `add` command of shadcn/ui does: `npx @veneer-ts/codemod add head`.
  `veneer list` shows the items: `head` (`<Head>`), `islands` (`bootIslands`), `with-args`
  (`withArgs`) and `query-params`. `add` again updates a copy that you did not change, and
  `--dry-run`, `--diff` and `--view` show the changes first. `veneer --version` shows the version.

### Patch Changes

- 0c159dc: `add` stops when the folder of `--cwd` does not exist, and when `--path` is empty and the record
  has another path. It names the JSON file that is not valid, and it accepts a folder such as `..foo`.
- e64e22f: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [e64e22f]
- Updated dependencies [8c16927]
  - @veneer-ts/compiler@0.1.0
  - @veneer-ts/ssr@0.1.0
