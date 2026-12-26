---
'@veneer-ts/codemod': minor
---

The `veneer` CLI has two new commands. `veneer add` copies the source of a Veneer item into your
Ember app, as the `add` command of shadcn/ui does: `npx @veneer-ts/codemod add head`.
`veneer list` shows the items: `head` (`<Head>`), `islands` (`bootIslands`), `with-args`
(`withArgs`) and `query-params`. `add` again updates a copy that you did not change, and
`--dry-run`, `--diff` and `--view` show the changes first. `veneer --version` shows the version.
