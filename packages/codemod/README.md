# @veneer-ts/codemod

The `veneer` command moves an Ember app to [Veneer](https://ember-workbench.dev/veneer/), and moves it
back. For each file that `veneer adopt` changes, it writes a test in the app. The test shows that
the change is safe. `veneer add` copies the source of a Veneer item into the app, so that you own
it (see [Copy the source](#copy-the-source-veneer-add)).

> Veneer is not released. The `@veneer-ts` packages are not on npm yet. After `veneer adopt`,
> the install of the app fails until Veneer is released.

## Commands

```sh
veneer adopt [path] [--features <list>] [--no-tests] [--dry-run]
veneer eject [path] [--dry-run]
veneer manifest <module> [--runtime host|js] --out <file>
veneer functions <manifest> --out <file> [--check]
veneer add [items...] [options]
veneer list
veneer --version
```

- `path` is the folder of the app, with its `package.json`. The default is the current folder.
- `adopt` moves the app to Veneer. It writes a test for each file that it changes.
- `eject` moves the app back to stock Ember. It removes the tests that `adopt` wrote.
- `--features` gives the parts of Veneer for `adopt`, with commas. The default is
  `literals,strings,vite,service`.
- `--no-tests` tells `adopt` to write no tests.
- `--dry-run` shows a unified diff of each change. It writes no file.
- `manifest` writes the manifest of the server functions of a Node host. With `--runtime js`, each
  entry has `"runtime": "js"`: the render sidecar runs these functions for a Ruby, Python or PHP
  host (`veneer-sidecar --functions`).
- `functions` writes the typed module of the server functions for the Ember app, from the
  manifest of the host. Each export calls `serverFunction` of `@veneer-ts/ember`, with the types
  of the args and of the value in camel case. The module is the same for the same manifest. With
  `--check`, it writes nothing, and the exit code is 1 when the module is missing or is not the
  module of the manifest. Run it in CI.
  A formatter changes the module, and then `--check` fails: put the module in the ignore file
  of the formatter (for example `.prettierignore`).

The command does not install packages. After `adopt` or `eject`, install the dependencies with
your package manager, then build the app and run its tests.

The exit code is 0 when the command is done. It is 1 when the command found an error: then it
writes no file. It is 2 for a usage error: an unknown command or feature, or a folder with no
`package.json`.

## Features

| Feature        | What `veneer adopt` changes                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `literals`     | In `.hbs`, `.gjs` and `.gts` files: `(array a b)` becomes `[a, b]`, and `(hash k=v)` becomes `{ k: v }`. Adds `@veneer-ts/compiler` to `devDependencies`.                     |
| `strings`      | In the same files: `(concat "a" b)` becomes `` `a${b}` ``. Adds `@veneer-ts/compiler` to `devDependencies`.                                                                   |
| `vite`         | Adds `veneerLiterals()` from `@veneer-ts/compiler/vite` as the first plugin of the Vite config, with its import. Adds `@veneer-ts/compiler` to `devDependencies`.             |
| `service`      | Adds `@veneer-ts/ember` (the `veneer` service) to `devDependencies`.                                                                                                          |
| `ember-source` | Changes `ember-source` to the Veneer build: `npm:@veneer-ts/ember-source@<version>-veneer.1`. This feature is never a default. The Veneer build starts at ember-source 7.4.2. |

### Literals and strings

A string in double quotes becomes text of the template string: `(concat "a" b)` becomes
`` `a${b}` ``. A different argument becomes a value in `${}`. Examples: a path, a number, a
string in single quotes, an empty string, and a string that ends in a backslash
(`(concat 'a' b)` becomes `` `${'a'}${b}` ``).

The Veneer compiler changes each literal back to a call of `(array)`, `(hash)` or `(concat)`
before Ember compiles the template. The compiler runs only as a Vite plugin. Thus `adopt`
changes templates only when the Vite config runs `veneerLiterals()`, or when the `vite` feature
adds it. An app without a Vite config must move to Vite (Embroider) first. Give
`--features service` to add only the service.

`adopt` edits the text of the template. Formatting, comments and other text do not change. No
line is added or removed. For each call, `adopt` makes sure that the Veneer build of the new text
is the same call. If it is not, the call does not change, and `adopt` tells you why. These calls
do not change:

- A call with a form that a literal cannot have: a positional argument of `hash`, a named
  argument of `array` or `concat`, a key that an object literal cannot have, a key two times.
- A call of a name that the file binds to a different value: an import with a different name, a
  local variable, or a block param (`as |hash|`).
- A `concat` call in a `.gjs` or `.gts` file without `import { concat } from '@ember/helper'`.
- An `array` or `hash` call that is a full mustache in the text of the template
  (`{{array 1 2}}`), and a call in a triple-stash.
- A `concat` call with whitespace between its arguments that the build of a template string
  cannot give back.
- All calls in a file that has Veneer syntax already: a literal, a template string, a hash
  literal (`(k=v)` or `{{k=v}}`) or a private name in a class template (`this.#name`). Thus a
  second `adopt` changes nothing. `adopt` tells you the kind of syntax and its place, for example
  `not changed. It has a Veneer hash literal at line 1, column 7 already.`

`adopt` never writes a hash literal (`(k=v)`) or a private name: it writes `{ k: v }` for a
`hash` call. A file that has these forms does not change.

For an object that is a full mustache, `adopt` writes `{{ { k: v } }}`. The Veneer build of this
text is `{{ hash k=v }}`, with a space after `{{` and before `}}`. Glimmer ignores these spaces.

In a `.gjs` or `.gts` file, `adopt` removes `array` and `hash` from the import from
`@ember/helper` when the file has no other use of them. It does this only for ember-source 7.1
and later (in `package.json` and in `node_modules`). In these versions, `array` and `hash` are
keywords in strict mode, and the template needs no import
([CHANGELOG, #21334 and #21336](https://github.com/emberjs/ember.js/blob/v7.4.2/CHANGELOG.md)).
`concat` is not a keyword, so its import stays.

### The Vite config

`adopt` edits the Vite config as text (`vite.config.js`, `.mjs`, `.ts`, `.cjs`, `.mts` or
`.cts`). It finds the `plugins: [` list and puts `veneerLiterals()` first. When the config has a
different shape, `adopt` stops with an error and changes no file. Examples: no `plugins: [` list,
two lists, or a CommonJS config. Then add the plugin yourself:

```js
import { veneerLiterals } from '@veneer-ts/compiler/vite'

export default defineConfig({
  plugins: [veneerLiterals(), ember(), babel({ babelHelpers: 'runtime', extensions })],
})
```

## The tests that adopt writes

`adopt` writes the tests in `tests/veneer/`, at the path of the file that they test. For
example, the test of `app/components/card.gjs` is `tests/veneer/app/components/card.gjs.test.mjs`.
Each test starts with the line `// Written by veneer adopt.`. `eject` removes only the files
with this line.

`adopt` also adds this script to `package.json`:

```json
"test:veneer": "node --test \"tests/veneer/**/*.test.mjs\""
```

Run the tests with `npm run test:veneer`. The tests use only Node (`node:test`) and
`@veneer-ts/compiler`. They need Node 22 or later. The script gives a glob, because
`node --test tests/veneer/` does not find the tests in a folder.

| File            | The test                                                                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A template      | Keeps the text of the file from before `adopt`. It builds the file with `transformModule` from `@veneer-ts/compiler`, and makes sure that the result is that text. Ember thus gets the same template as before. |
| `vite.config.*` | Makes sure that the config imports `veneerLiterals` and calls it in `plugins`, and that the plugin runs before the other plugins (`enforce: 'pre'`).                                                            |
| `package.json`  | Makes sure that the Veneer packages are in `devDependencies`, that `ember-source` is the Veneer build (with the `ember-source` feature), and that `test:veneer` runs the tests.                                 |

The build of a template is not always the old text exactly. The test lists each difference with
its line and column, and tells why. There are two differences:

- The space after `{{` and before `}}` of an object that is a full mustache.
- The import of `array` or `hash` that `adopt` removed.

When you change a template after `adopt`, its test can fail. Then run `eject` and `adopt` again,
or remove the test.

## veneer eject

`eject` does these steps:

- For each template with Veneer syntax, it writes the text from before `adopt`, when the test of
  the file has this text and the Veneer build of the file is still the same. Else it writes the
  Veneer build: `(array)`, `(hash)` and `(concat)` in place of each literal, and an accessor
  function for each private name (see below).
- Before ember-source 7.1, `array` and `hash` are not keywords in strict mode. When the range of
  `ember-source` after `eject` (or the version in `node_modules`) is before 7.1, the Veneer build
  imports `array` and `hash` from `@ember/helper` in each `.gjs` and `.gts` file that needs them.
- It removes `veneerLiterals()` and its import from the Vite config.
- It removes `@veneer-ts/compiler`, `@veneer-ts/ember` and the `test:veneer` script from
  `package.json`.
- It gives back the range of `ember-source` from before `adopt`. The test of `package.json` has
  this range.
- It removes the tests that `adopt` wrote, and the folders that become empty.

`adopt` and then `eject` give back each file byte for byte, when no file changed between the two
commands.

### Hash literals and private names

`eject` writes stock Glimmer for the syntax of the post "Polaris: What I'm Working On":

| Veneer                      | After `eject`                                   |
| --------------------------- | ----------------------------------------------- |
| `(size="large")`            | `(hash size="large")`                           |
| `@options={{size="large"}}` | `@options={{hash size="large"}}`                |
| `["Tom" "Katie" @person]`   | `(array "Tom" "Katie" @person)`                 |
| `{{this.#count}}`           | `{{(__veneer_private_count this)}}`             |
| `{{this.#user.name}}`       | `{{(get (__veneer_private_user this) "name")}}` |

Stock Ember cannot read a private name in a template. Thus, for a private name, `eject` writes
the accessor function of the Veneer build into the file. Stock Ember runs it:

```gjs
import { get } from '@ember/helper';let __veneer_private_user;import Component from '@glimmer/component';
export default class Card extends Component {
  #user = { name: 'Ada' };
  static { __veneer_private_user = (o) => o.#user; } <template>{{(get (__veneer_private_user this) "name")}}</template>
}
```

`eject` tells you about each file with an accessor. In a `.gts` file, the accessor has the type
`(o: any) => any`, and `eject` gives a warning: Glint does not check the value that the template
reads. To remove the accessor, make the field public, or give the value to the template with a
public getter.

## Copy the source: veneer add

`veneer add` copies the source of a Veneer item into your Ember app, as the `add` command of
shadcn/ui does. You own the copy. Change it as necessary.

```sh
npx @veneer-ts/codemod add head
```

The command is `veneer`. Without an install, run it with `npx @veneer-ts/codemod`: the npm
package `veneer` is a different package. This command writes the source of `<Head>` into `app/veneer/ember/head.ts`. It also writes each
file that the item imports. `veneer list` shows the items:

| Item           | What it copies                                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `head`         | `<Head>` of `@veneer-ts/ember`: the title, the meta tags and the link tags of the page, on the server and in the browser.                                                            |
| `islands`      | `bootIslands` of `@veneer-ts/ember`, and the shim that gives each island root its name in Ember Inspector (ember-source 7.4.x).                                                      |
| `with-args`    | The `withArgs` helper of `@veneer-ts/shims`, and its check of the ember-source version (`>=7.4.0 <7.7.0`).                                                                           |
| `query-params` | All of `@veneer-ts/query-params`: the codecs, `defineQueryParams`, `routeQueryParams` and `queryParamsFor`. One item: a `list` codec needs the `defineQueryParams` of the same copy. |

The registry does not have the server code (the renderers, the sidecar and the host adapters),
the compiler, the typed router or the server functions. The server functions of the app import
`@veneer-ts/ember`, and a copy of the client cannot replace it.

Each item imports only Ember, so `add` installs no npm package. The copies are TypeScript (`.ts`)
with `.js` in each relative import, as the packages are. Vite and TypeScript find the `.ts` file.

Import each copy from `app/veneer`, in place of its package. Do not use a copy and its package
for the same item: each one keeps its own state. For example, two `<Head>` components write
different tags.

| Option          | Short | What it does                                                                     |
| --------------- | ----- | -------------------------------------------------------------------------------- |
| `--yes`         | `-y`  | Do not ask. Files that you changed stay as they are.                             |
| `--overwrite`   | `-o`  | Overwrite the files that exist.                                                  |
| `--cwd <cwd>`   | `-c`  | The folder of your app (default: the current folder).                            |
| `--all`         | `-a`  | Add all the items.                                                               |
| `--path <path>` | `-p`  | The folder of the copies (default: the path in `veneer.json`, or `app/veneer`).  |
| `--silent`      | `-s`  | Show no output.                                                                  |
| `--dry-run`     |       | Show the changes, and write nothing.                                             |
| `--diff [path]` |       | Show the diffs: the first five changed files, or the named file. Writes nothing. |
| `--view [path]` |       | Show the files of this version: the first five, or the named file.               |

The first `add` writes `veneer.json`: the path of the copies, and a hash of each file that it
wrote. Later commands read it. Commit it with the copies.

To update a copy, run `add` again with the version that you want. A copy that you did not change
gets the new version. The CLI does not overwrite a copy that you changed without a question:

```sh
npx @veneer-ts/codemod@latest add head --dry-run         # the files that change
npx @veneer-ts/codemod@latest add head --diff head.ts    # the change to one file
npx @veneer-ts/codemod@latest add head --overwrite       # use the new version
```

The copies of `islands` and `with-args` use private APIs of ember-source. After an upgrade of
ember-source, run `add` again to get the version of the shim for it.

The guide page [Copy the source](https://ember-workbench.dev/veneer/guide/copy/) has the details.

## Use as a library

The package also exports the functions of the command. `planAdopt` and `planEject` read the app
and give a plan. `writePlan` writes a plan, and `planDiff` gives its unified diff. A plan with an
error has `ok: false`. `rewriteTemplate` and `rewriteModule` change one file.

```ts
import { planAdopt, writePlan } from '@veneer-ts/codemod'

const plan = planAdopt({ root: '/path/to/app', features: ['literals', 'vite'] })
if (plan.ok) writePlan(plan)
```

## Limits

- `adopt` does not change a file that has Veneer syntax already. Thus it cannot finish a file
  that a person moved to Veneer partly.
- The accessor functions that `eject` writes for the private names are not idiomatic Ember. They
  are on one line with the imports and before the `<template>`, so the line numbers stay.
- The edit of the Vite config uses text, not a parser. A config that it cannot read stops the
  command.
- When a template changed after `adopt`, `eject` writes the Veneer build. Then the spaces of
  `{{ hash ... }}` stay, and the import of `array` or `hash` does not come back.
- When `tests/veneer/package.json.test.mjs` is not there, `eject` cannot know the old range of
  `ember-source`. It writes the version of the alias, and tells you.
- The `ember-source` feature writes an alias to `@veneer-ts/ember-source`. This package is not on
  npm yet.
