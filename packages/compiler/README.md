# @veneer-ts/compiler

Array literals, object literals, hash literals, template strings and private names
(`this.#name`) in Ember templates, for [Veneer](https://ember-workbench.dev/veneer/). The compiler
changes each one to stock Glimmer before Ember compiles the template: a call of a stock Ember
helper (`(array)`, `(hash)`, `(concat)` or `(get)`), or a call of an accessor function. The app
runs on stock `ember-source`.

> Veneer is not released. Do not use this package in production yet.

| You write                                      | Ember gets                                  |
| ---------------------------------------------- | ------------------------------------------- |
| `[1, 2]` or `[1 2]`                            | `(array 1 2)`                               |
| `{ a: 1 }`                                     | `(hash a=1)`                                |
| `(a=1)`                                        | `(hash a=1)`                                |
| `{{a=1}}` (the full mustache)                  | `{{hash a=1}}`                              |
| `` `Hi ${@name}` ``                            | `(concat "Hi " @name)`                      |
| `this.#count` (in the `<template>` of a class) | `(__veneer_private_count this)`             |
| `this.#user.name`                              | `(get (__veneer_private_user this) "name")` |

## The syntax

```hbs
{{my-helper [1, 2] opts={ a: 1 }}}
{{! Ember gets: }}
{{my-helper (array 1 2) opts=(hash a=1)}}

<TagList @tags={{["a", "b"]}} />
{{! Ember gets: }}
<TagList @tags={{array "a" "b"}} />

{{#each [{ name: "a" }, { name: "b" }] as |item|}}{{item.name}}{{/each}}
{{! Ember gets: }}
{{#each (array (hash name="a") (hash name="b")) as |item|}}{{item.name}}{{/each}}

{{#let { title: @post.title, count: 1 } as |post|}}{{post.title}}{{/let}}
{{! Ember gets: }}
{{#let (hash title=@post.title count=1) as |post|}}{{post.title}}{{/let}}
```

- A literal can be in each place of a mustache where a value can be: a param, a named param, an
  argument of a component, a sub-expression, a block, or a different literal.
- An array item, and the value of an object key, is one value: a path (`@post.title`,
  `this.tags`), a string, a number, `true`, `false`, `null`, `undefined`, a sub-expression or a
  literal. Put a helper call in parentheses: `[(concat "a" b)]`.
- Commas are optional. A space also separates two values, so `[1 2 3]` is `[1, 2, 3]`. One comma
  after the last value is permitted. A comma at the start, or two commas together, is an error.
- A key is a name that Glimmer accepts as a hash key: the characters of a Handlebars ID, but not
  `:`. Examples: `title`, `data-id`, `_private`, `$el`. These are errors: a key in quotes, a
  computed key (`[key]: value`), a spread (`...rest`), a key with no value (`{ title }`), and the
  same key two times in one object.
- A literal that is the full mustache becomes the helper call itself: `{{["a"]}}` becomes
  `{{array "a"}}`.
- `{{{` always opens a triple-stash. For an object as the full mustache, put a space after the
  `{{`: `@post={{ { title: "x" } }}`.
- `}}}` after an object is the end of the object and the end of the mustache:
  `{{foo {a: 1}}}` becomes `{{foo (hash a=1)}}`.
- After `.`, `/` or `@`, a `[` starts an escaped path segment, as in stock Glimmer:
  `{{this.[foo bar]}}` does not change. Stock Glimmer also reads `{{[foo bar]}}` as an escaped
  segment. Veneer reads it as an array, so write `{{this.[foo bar]}}`.
- Text, HTML, attribute text, strings, comments (`{{! }}` and `{{!-- --}}`), escaped mustaches
  (`\{{`) and raw blocks do not change. Whitespace control (`{{~ ~}}`) stays.

## Hash and array literals in the syntax of the Handlebars parser

The post "Polaris: What I'm Working On" (Yehuda Katz) gives a syntax for hash and array
literals. The Handlebars parser of ember-source has this syntax (see "Upstream status" below).
Veneer reads it too:

```hbs
{{greet (greeting="Good night" target="sky")}}
{{! Ember gets: }}
{{greet (hash greeting="Good night" target="sky")}}

<Greet @greeting={{hello="Hello" target="world"}} />
{{! Ember gets: }}
<Greet @greeting={{hash hello="Hello" target="world"}} />

{{greet
  [
    (greeting="Good night" target="sky")
    (greeting="Good night" target="air")
  ]
}}
{{! Ember gets: }}
{{greet
  (array
    (hash greeting="Good night" target="sky")
    (hash greeting="Good night" target="air")
  )
}}

<Hello @people={{["Tom" "Katie" @person]}} />
{{! Ember gets: }}
<Hello @people={{array "Tom" "Katie" @person}} />
```

- A hash literal is a sub-expression that starts with a key and `=`: `(key=value ...)`. It
  becomes `(hash key=value ...)`. It can be in each place where a sub-expression can be, and in
  an array literal, an object literal or a `${}`.
- A mustache that starts with a key and `=` is a hash literal: `{{key=value}}` becomes
  `{{hash key=value}}`. This is rule 22 of the grammar of the parser. As the value of an argument
  or an attribute, the mustache gives the object. In the text of an element, the mustache shows
  nothing, as `{{hash a=1}}` shows nothing: Glimmer shows no text for an object. A test renders
  each case.
- A key is a Handlebars ID: `data-id`, `$b`, `_c` and `d:e` are keys. Spaces can be around the
  `=`.
- These are not hash literals, as in the parser: a call (`(foo a=1)`, `(a.b c=1)`), a block
  (`{{#foo a=1}}`), `{{else=1}}` (the lexer reads `{{else` as one token), `{{@a=1}}`,
  `{{"a"=1}}`, and `true`, `false`, `null`, `undefined` or a number before a space and `=`
  (`(true = 1)`). The rules of these keywords come before the ID rule in the lexer.
- A triple-stash (`{{{a=1}}}`) does not change. The grammar has no hash literal there, and
  Glimmer stops with a parse error.
- Commas in an array literal are optional, so the array of the post, `["Tom" "Katie" @person]`,
  works with no change.
- The syntax of the parser and the JavaScript syntax mix: ``(a=[1, 2] b={ c: `x${y}` })``.

## Private names (`this.#name`)

In the `<template>` of a class in a .gjs or .gts module, a path can read a private field, a
private getter or a private method of the class. The example of the post:

```gjs
export default class extends Component {
  #target = "world";

  <template>
    Hello {{this.#target}}
  </template>
}
```

Ember gets `Hello {{(__veneer_private_target this)}}`, and the class gets
`static { __veneer_private_target = (o) => o.#target; }` before the `<template>`. A larger
example:

```gjs
import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';

export default class Counter extends Component {
  @tracked count = 1;
  #items = ['a', 'b'];
  get #double() { return this.count * 2; }

  <template>
    <p>{{this.#double}}</p>
    {{#each this.#items as |item|}}<i>{{item}}</i>{{/each}}
    <Total @count={{this.#items.length}} />
  </template>
}
```

Ember gets:

```gjs
import { get } from '@ember/helper';let __veneer_private_double, __veneer_private_items;import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';

export default class Counter extends Component {
  @tracked count = 1;
  #items = ['a', 'b'];
  get #double() { return this.count * 2; }

  static { __veneer_private_double = (o) => o.#double; __veneer_private_items = (o) => o.#items; } <template>
    <p>{{(__veneer_private_double this)}}</p>
    {{#each (__veneer_private_items this) as |item|}}<i>{{item}}</i>{{/each}}
    <Total @count={{(get (__veneer_private_items this) "length")}} />
  </template>
}
```

- Only code in the class body can read a private name. Thus the transform declares an accessor
  function for each private name at the start of the module, and sets it in a static block of
  the class, before the `<template>`. The template calls the accessor as a helper. A plain
  function is a helper in Ember: `FunctionHelperManager` in
  `dist/dev/packages/shared-chunks/api-PyzZqscb.js` of ember-source 7.4.2 calls it with the
  positional arguments.
- The accessor is a variable of the module, so the template has it in scope in the two forms of
  RFC 931: the explicit form (`scope: () => ({ ... })`) and the implicit form (`eval`) that
  `content-tag` writes. The static block comes before the static block of the template, so the
  accessor has its value when `template()` checks the scope.
- A path below a private name uses the stock `get` helper: `this.#user.name` becomes
  `(get (accessor this) "name")`. ember-source 7.4.2 does not have `get` as a keyword in strict
  mode, so the transform adds `import { get } from '@ember/helper';` when a template needs it.
- The read is reactive. The helper reads the private name in a tracking frame, so a change of
  the tracked state that a private getter reads renders the template again. A test renders a
  component, changes the state, and reads the HTML again.
- A private name of a different object of the class works: `{{@other.#count}}`, and a private
  name below a private name: `{{this.#next.#count}}`. A private name of a class around the class
  works too.
- A private name can be in each place that takes a value: a param, a named param, an argument,
  an attribute, an `{{#each}}` source, a `{{yield}}`, a sub-expression, a literal and a `${}`.
- Each class gets its own accessors. The name of an accessor is `__veneer_private_<name>`. When
  the module has that name already, the transform adds `_2`, `_3` and so on.
- In a .gts module, the accessor has the type `(o: any) => any`. TypeScript cannot name the type
  of a private name outside the class.
- The rewrite does not add or remove a newline.

The transform stops with a `LiteralError` that has the line and the column:

- `A private name is only in the <template> of a class body.`: a private name in a .hbs
  template, in `rewriteLiterals`, or in a `<template>` that is not a member of a class.
- `The class has no private name "#name".`: the class does not declare the name.
- `A private name cannot be the name of a helper, a component, a modifier or a block.`: a private
  name with arguments (`{{this.#format 1}}`), at the start of a sub-expression
  (`(this.#format)`), as a block (`{{#this.#list}}`) or as a tag (`<this.#Child />`). Give the
  value a local name first: `{{#let this.#format as |format|}}{{format 1}}{{/let}}`. A private
  method is a value with no `this`: use a private arrow function field
  (`#format = (value) => ...`).
- `A segment in brackets cannot come after a private name.`: `this.#map.[a b]`. Use `get`.
- `Expected a name after ".#".` and `Expected a path before ".#".`: `{{this.# count}}` and
  `{{this .#count}}`. The parser of ember-source accepts these. Veneer does not.

`@tracked accessor #count` (a decorator of the TC39 proposal) does not work in ember-source
7.4.2. `tracked` supports only the decorators of TypeScript and Babel (`target, key,
descriptor`). It reads the TC39 call `(value, context)` as the standalone form
`tracked(initialValue)`, and the field shows `[object Object]`. A test shows it
(`dist/dev/packages/shared-chunks/tracked-B_lHjr0V.js`, `function tracked`). Use a private getter
that reads a `@tracked` field, or a private field with a tracked value:
`#count = tracked(1);` and `{{this.#count.value}}`.

## Lines and errors

The rewrite does not add or remove a newline. Each line of the result is the same line of the
source, so an error from Glimmer and a stack trace show the correct line. The transform also
gives a source map, with a segment for each line, each change and each word.

A literal that cannot become a helper call stops the build with a `LiteralError`. The error has
the file, the `line` and the `column`. Lines and columns start at 1. A column counts UTF-16
code units, as Glimmer and source maps do.

## Template strings

A template string in a mustache becomes a call of the stock `concat` helper.

```hbs
<h1>{{`Hello ${@name}!`}}</h1>
{{! Ember gets: }}
<h1>{{concat "Hello " @name "!"}}</h1>

<Badge @label={{`${@count} items`}} />
{{! Ember gets: }}
<Badge @label={{concat @count " items"}} />

{{my-helper [`#${@id}`] label=`${(t "greeting")}, ${@name}`}}
{{! Ember gets: }}
{{my-helper (array (concat "#" @id)) label=(concat (t "greeting") ", " @name)}}
```

- A template string can be in each place of a mustache where a value can be. A template string
  that is the full mustache becomes the `concat` call itself. In a different place, it becomes a
  sub-expression: `(concat ...)`.
- `${}` holds one value: a path, a string, a number, `true`, `false`, `null`, `undefined`, a
  sub-expression, an array or object literal, or a different template string. Put a helper call
  in parentheses: `${(t "greeting")}`. An empty `${}` is an error.
- Each text part becomes a Glimmer string, and each `${value}` becomes the value. Two values with
  no text between them become two arguments: `` `${a}${b}` `` becomes `concat a b`.
- A template string with no `${}` becomes a Glimmer string, with no helper: `` `abc` `` becomes
  `"abc"`. An empty template string becomes `""`.
- Escapes: `` \` `` is a backtick, `\$` is a dollar sign (thus `\${` is the text `${`) and `\\` is a
  backslash. A backslash before a different character is an error. For example, `\n` is not a
  newline: write the newline in the text.
- A `"` in the text becomes `\"` in the Glimmer string. The Handlebars lexer of ember-source
  7.4.2 reads a string with `/"(\\["]|[^"])*"/` and changes only `\"` to `"` (`performAction` in
  `node_modules/ember-source/dist/dev/packages/shared-chunks/compiler-BHFFl-fv.js`). Thus the
  other backslashes stay as they are, and the Glimmer string has the same text as the template
  string. A test parses each result with the Glimmer parser and compares the text.
- A text part cannot end in a backslash, for example `` `C:\\${dir}` ``. The lexer reads a backslash
  before the closing quote of a string as an escape when a quote comes later in the template. No
  Glimmer string can end in a backslash safely, so the rewrite stops with an error.
- A newline in the text stays a newline in the Glimmer string, so the line numbers do not change.
  A CR LF line end stays CR LF. (A JavaScript template literal changes it to LF.)
- `concat` gives an empty string for `null` and `undefined`. A JavaScript template literal gives
  `"null"` and `"undefined"`.
- The rewrite adds quotes. Thus a `"` string before a template string in the same template must
  have a closing quote, and must not end in `\"` (as `"C:\"` does). Else the rewrite stops with an
  error.
- Text, HTML, strings and comments do not change: a backtick there is not a template string.

## Strict mode (.gjs and .gts)

In ember-source 7.4.2, `array` and `hash` are keywords in strict mode. The template compiler
imports them for you: see `auto-import-builtins.js` in
`node_modules/ember-source/dist/dev/packages/@ember/template-compiler/lib/plugins/`. Thus the
transform adds no import. In loose mode (.hbs), `array` and `hash` are global helpers.

For an Ember that does not have these keywords, set `importHelpers: true`. The transform then
adds `import { array, hash } from '@ember/helper';` to each .gjs and .gts module that has a
literal. The import has only the helpers that the literals use, and not a helper that the module
imports already. It goes before the first line of code, on the same line, so the line numbers do
not change.

ember-source 7.4.2 does not have `concat` as a keyword in strict mode (`keywordNames` in the
same file has `array` and `hash`, but not `concat`). Thus the transform adds
`import { concat } from '@ember/helper';` to each .gjs and .gts module with a template string
that has a `${}`, with or without `importHelpers`. It does not add the import when the module
imports `concat` from `@ember/helper` already. A .hbs template needs no import: `concat` is a
global helper in loose mode. `rewriteLiterals` gives template text only, so it adds no import:
in strict mode, put `concat` in the scope of the template.

The `get` helper of a private name is not a keyword in ember-source 7.4.2 either. The transform
adds `import { get } from '@ember/helper';` when a template has a path below a private name.

A local name `array`, `hash`, `concat` or `get` hides the keyword or the import. The transform
stops with an error when a module imports or declares a different `array`, `hash`, `concat` or
`get` (for example `import { get } from '@ember/object'`), or when a template that needs the
helper has a block param with one of these names. Rename the local name or the block param.

## Vite

```js
// vite.config.mjs
import { defineConfig } from 'vite'
import { veneerLiterals } from '@veneer-ts/compiler/vite'

export default defineConfig({
  plugins: [
    veneerLiterals(),
    // The Ember plugins of the app.
  ],
})
```

The plugin has `enforce: 'pre'`, so it runs before the plugins that compile the templates. It
changes each module with a name that ends in `.gjs`, `.gts` or `.hbs`. A query after the name
(`?import`) has no effect. `veneerLiterals({ importHelpers: true })` adds the imports of `array`
and `hash` too.

## The API

- `rewriteLiterals(template)` gives the template text with `(array)`, `(hash)` and `(concat)` in
  place of each literal and each template string. A private name is an error: the template text
  has no class.
- `transformModule(source, filename, options?)` gives `{ code, changed, map, literals }`. In a
  .gjs or .gts module, only the text in each `<template>` changes: `content-tag` finds the
  templates. A .hbs module is all template text. A module of a different kind does not change.
  `literals` has the kind (`'array'`, `'hash'`, `'template'` or `'private'`), the line and the
  column of each outer literal and each path with a private name.
- `LiteralError` is a `SyntaxError` with `reason`, `line`, `column` and `filename`.

## The rollback codemod

The codemod is the way back to stock Ember. It writes `(array)`, `(hash)` and `(concat)` in place
of each literal and each template string, and an accessor function for each private name. A .gjs
or .gts file with a template string gets the `concat` import, and a file with a path below a
private name gets the `get` import. Stock Ember runs the result.

```bash
npx veneer-literals check app
npx veneer-literals rollback app
npx veneer-literals check app
```

- `rollback <file or folder...>` changes the files in place and shows each file that it
  changes. A bad literal shows as `file:line:column: reason`. The other files still change, and
  the exit code is 1.
- `check <file or folder...>` changes no file. It shows each file that has a literal, a
  template string or a private name, as `file:line:column: N literals`, with the place of the first one. The exit
  code is 1 when a file has a literal or a bad literal. Use it in CI after the rollback.
- In a folder, the commands read each .gjs, .gts and .hbs file. They skip `node_modules` and
  `dist`.
- `--import-helpers` adds the imports of `array` and `hash` too, for an Ember that does not have
  these keywords.
- A bad command line, or a path that does not exist, gives exit code 2.

After the rollback, remove `veneerLiterals()` from the Vite config and remove this package.

## Upstream status

The Handlebars parser of ember-source has the hash literals, the array literals and the private
paths. Glimmer does not have them. This is true for ember-source 7.4.2 and for 7.6.0-alpha.5
(`dist/dev/packages/shared-chunks/compiler-*.js` of each version, `parseWithoutProcessing`):

- `(key=value)` and `{{key=value}}`: the parser makes a `HashLiteral` node by default
  (`options.syntax.hash`). Glimmer 7.4.2 stops with `this[node.type] is not a function`. Glimmer
  7.6.0-alpha.5 stops with "Hash literals are not supported. Use named arguments
  (`{{helper foo=bar}}`) or the `hash` helper (`(hash foo=bar)`) instead".
- `[a b]`: the parser makes an `ArrayLiteral` node only with `options.syntax.square` set to
  `'node'` (or a function). The default is `'string'`: `{{[a b]}}` is an escaped path segment.
  Glimmer cannot compile an `ArrayLiteral` node.
- `this.#name`: the lexer reads `.#` as a separator of its own (`PRIVATE_SEP`), and the path keeps
  `#name` as a segment. Glimmer reads a property with the name `#name`, which is not there. The
  template shows nothing, with no error. A test shows it for 7.4.2.

`tests/upstream.test.ts` uses the parser of ember-source 7.4.2 as an oracle. The parser gets a
function for `syntax.square` and for `syntax.hash`, which records the place of each literal. For
each template, the test checks that Veneer finds the same literals at the same places, that each
change is in a literal, and that stock Glimmer reads the rewrite as the parser reads the source.
A grammar fuzz test makes 1500 random templates.

Veneer does not agree with the parser in these places:

- After `.`, `/` or `@`, `[` starts an escaped path segment in Veneer, as in stock Glimmer
  (`{{foo.[bar baz]}}`, `{{@items.[0]}}`). With `square: 'node'`, the parser stops with a parse
  error.
- `{{[weird key]}}` is an array in Veneer and in the parser with `square: 'node'`. In stock
  Glimmer (the default `'string'`), it is a path. Write `{{this.[weird key]}}` for the path.
- The JavaScript syntax of Veneer (commas, `{ key: value }`, template strings) is not in the
  parser.
- `{{this.# name}}` and `{{this .#name}}`: the parser accepts them. Veneer stops with an error.
- Veneer reads a private name only in the `<template>` of a class body, where JavaScript can
  read it.

## Known gaps

- Glint, Prettier, ember-template-lint and the editors do not know the literal syntax, the
  template strings or the private names yet. They show errors for them. The plan gives each tool
  the same rewrite before the literals ship.
- The syntax can change: Veneer follows upstream when upstream decides.
- The transform finds the private names of a class with a small reader of the JavaScript, not a
  parser. A class around the class of the template counts only when the code before its `{` is
  `class`, a name and an `extends` clause with no `{` in it.
- A private name as a modifier (`<div {{this.#modifier}}>`) becomes `{{(accessor this)}}`. No
  test runs it in a browser.
- The check for a local `array`, `hash` or `concat` reads the imports, and the declarations at
  the start of a line. It is not a JavaScript parser, so it does not find a name from destructuring
  (`const { hash } = x`) or a function parameter.
- The check for a block param does not know the scope of a block. It stops for each block param
  `array`, `hash` or `concat` in a template that needs that helper.
- A template string with no closing backtick reads to the end of the template, as a JavaScript
  template literal does. The error shows the place of the opening backtick.
- The source map has no segment inside a word. A column inside a long word points at the start
  of the word.

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
