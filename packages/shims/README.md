# @veneer-ts/shims

Shims on private Ember APIs, for [Veneer](https://ember-workbench.dev/veneer/). Each shim gives a
feature that stock Ember does not have yet. A shim uses private APIs, so the package supports
only the ember-source versions that CI tests. See [The pin](#the-pin).

> Veneer is not released. Do not use this package in production yet.

## withArgs

Stock Ember cannot give an object of args to a component: `(component)` takes each named arg by
name, in the template. `withArgs` gives a curried component with a named arg for each key of an
object.

```gjs
import { withArgs } from '@veneer-ts/shims';
import Child from './child';

<template>
  {{#let (withArgs Child @options) as |C|}}
    <C @extra="x" />
  {{/let}}

  {{! Give all the args of this component to Child. }}
  <Layout @body={{withArgs Child this.args}} />
</template>
```

- The named args are the own enumerable keys of the object (`Object.keys`). `this.args` of a
  Glimmer component gives each arg of the component.
- An arg of the invocation wins over a key of the object: `<C @extra="x" />` gives `"x"`, also
  when the object has a key `extra`. This is how Glimmer adds curried args: it keeps each arg of
  the invocation and adds only the other names.
- With `(component)`, the last curry wins. `(withArgs (component Child a=1) args)` gives
  `args.a`. `(component (withArgs Child args) a=1)` gives `1`.
- It works with a class component, a template-only component and a curried component. It does
  not take a component name (a string). Use `(withArgs (component "child") args)` in loose mode.
- A change to a tracked value in the object renders the child again, with the same instance of
  the child. A new object with the same keys (for example a new `(hash)`) also keeps the
  instance. A new set of keys, or a different component, makes a new instance of the child.
- A `null` or `undefined` component gives `null`, as `(component)` does. A `null` or
  `undefined` object gives no named args.
- These are errors: a string or a number as the component, an object that is not an object
  (`5`), one positional argument, and a named argument (`(withArgs Child args a=1)`).

### How it works

`withArgs` is a helper with a helper manager (public API: `setHelperManager` and `capabilities`
of `@ember/helper`). Its value is a curried component, as `(component)` gives. Ember's own
`{{mount}}` helper makes a curried component in the same way.

- The helper reads the component, the object and the keys of the object. It does not read the
  values. For each key, a compute ref reads the value from the current object when the child
  reads the arg. Thus a new value renders only the child again.
- The helper keeps the last curried component. When the component and the set of keys do not
  change, it gives the same curried component, and Glimmer keeps the child.

### The private APIs

All the paths are in `node_modules/ember-source/` of ember-source 7.4.2.

- `curry`, `createCapturedArgs` and `EMPTY_POSITIONAL` of `@glimmer/runtime`:
  `dist/dev/packages/@glimmer/runtime/index.js`, from
  `dist/dev/packages/shared-chunks/arguments-LEaMCStR.js`. The types are in
  `types/stable/@glimmer/runtime/lib/curried-value.d.ts` and
  `types/stable/@glimmer/runtime/lib/vm/arguments.d.ts`.
- `createComputeRef` of `@glimmer/reference`: `dist/dev/packages/@glimmer/reference/index.js`.
  The types are in `types/stable/@glimmer/reference/lib/reference.d.ts`.
- The curried type of a component is `0` (`CurriedComponent = 0` in
  `types/stable/@glimmer/interfaces/lib/curry.d.ts`). Ember's `mountHelper` in
  `dist/dev/packages/shared-chunks/setup-registry-Lc-bhMmS.js` calls `curry(0, ...)` too.
- The merge of the args: `VM_PREPARE_ARGS_OP` (`args.named.merge(...)`) and
  `NamedArgumentsImpl.merge` in `dist/dev/packages/shared-chunks/arguments-LEaMCStR.js`.

### In Ember Inspector

Ember Inspector shows the debug render tree. In this tree, a child of `withArgs` has the same
name as a child of `(component)`. `withArgs` does not make a name worse, and it does not add a
node to the tree. `tests/with-args.test.ts` renders each case with `withArgs` and with
`(component)`, and reads the tree as Ember Inspector does (`captureRenderTree` of
`@ember/debug`). The names in ember-source 7.4.2:

- `(withArgs Greeting @options)`, with `Greeting` a class component: `Greeting`, the name of the
  class.
- `(withArgs Badge @options)`, with `Badge` a template-only component:
  `(unknown template-only component)`. `<Layout @body={{withArgs Badge this.args}} />` gives
  `Layout`, then `(unknown template-only component)`.
- `(component Greeting)` and `(component Badge)` give the same names.
- Only a direct invocation, `<Badge />`, gives a template-only component its local name, `Badge`.
- Glimmer keeps one name for each component in a renderer, and the first name stays. When a
  template invokes `<Badge />` before the curried component renders, the curried component is
  `Badge` too. When the curried component renders first, a later `<Badge />` in a different
  template has no name. This is the same with `(component)`.

`withArgs` cannot give the local name. In ember-source 7.4.2
(`dist/dev/packages/shared-chunks/arguments-LEaMCStR.js`):

- The template compiler gives the local name only to a direct invocation:
  `constants.component(definition, owner, false, lexical?.at(...))` in
  `shared-chunks/index-BYUSIu_W.js`, line 65.
- A value in the scope of a template has no debug label: `createConstRef(value, false)` in
  `VM_CONSTANT_REFERENCE_OP`, lines 380-384. Thus the helper cannot read the name `Badge`.
- `VM_RESOLVE_DYNAMIC_COMPONENT_OP` and `VM_RESOLVE_CURRIED_COMPONENT_OP` give the label of the
  invocation (`<B>`) only to a component that is not curried: lines 978-983 and 1003-1008.
- `VM_PREPARE_ARGS_OP` gets the definition of a curried component with
  `constants.component(resolvedDefinition, owner)`, with no name: line 1082.

## The pin

`src/version.ts` has `SUPPORTED_EMBER`, `>=7.4.0 <7.7.0`. It is the same range as the peer
dependency on `ember-source`, and a test checks that. At its first use, each shim reads
`VERSION` of `@ember/version` (public API) and calls `checkEmberVersion`. For a version out of
the range, the shim throws an `UnsupportedEmberError` with the version, the range and the reason.
A prerelease (`7.5.0-beta.1`) is out of the range, as npm semver reads the range.

- `checkEmberVersion(version)` throws an `UnsupportedEmberError` for a version out of the range.
- `assertSupportedEmber()` checks the ember-source of the app one time.

To make the range larger, run the tests on the new ember-source version first, then change the
peer dependency and `SUPPORTED_EMBER` together.

## Not built: error boundaries

An error boundary catches an error in the render of a subtree and renders a fallback. Stock
ember-source 7.4.2 has no hook for this, so this package does not have an `<ErrorBoundary>`.
The findings, from the source in `node_modules/ember-source/dist/dev/packages/`:

- The append VM has no catch. `VM.execute` in `shared-chunks/render-Dsk6Ufqq.js` has a `try` and
  a `finally`: on an error, it closes the open blocks of the element builder, calls
  `resetTracking()`, and throws the error again.
- The update VM has no catch either. `UpdatingVM.execute` in the same file has a `try` and a
  `finally` only. `TryOpcode.handleException` and `UpdatingVM.throw()` are not for errors:
  `Assert` and `AssertFilter` in `shared-chunks/arguments-LEaMCStR.js` call `vm.throw()` when a
  value changes, and `handleException` then renders the block again.
- The renderer stops the root after an error. `errorLoopTransaction` in
  `shared-chunks/index-CIxO0NXy.js` changes the render function of the root to a function that
  only logs "Attempted to rerender, but the Ember application has had an unrecoverable error
  occur during render".
- The only `catch` blocks in the render path are for debug data: `reifyNamedDebug` and
  `reifyPositionalDebug` in `shared-chunks/arguments-LEaMCStR.js`, a label in
  `shared-chunks/setup-registry-Lc-bhMmS.js`, and an assertion message in
  `shared-chunks/cache-DGDPVCpC.js`. The build has no "unwind" and no "ErrorBoundary". The word
  "recover" is only in the Handlebars parser and in the "unrecoverable error" warning.

What we saw in Node (a scratch test with ember-source 7.4.2, not in this package):

- An error in the first render of a route template does not reject `instance.visit()`. The
  promise resolves, the DOM has the part that rendered before the error, and the error is an
  unhandled promise rejection: it comes from a Backburner autorun
  (`Renderer.appendOutletView`). The renderer of `@veneer-ts/ssr` catches this error for each
  request, and the request rejects (see "An error in a route template" in its README). That is
  not a boundary: the page fails, not one part of it.
- An error in a later render does not reject `renderSettled()`. The DOM keeps the last good
  render, and the root does not render again: a later change logs the "unrecoverable error"
  warning.

What upstream needs:

1. The append VM (`VM` in `@glimmer/runtime`): a try frame for a block. At the start of the
   block it records the state: the stack, the open blocks of the element builder, the updating
   opcodes, the destructors and the tracking frame. On an error, it goes back to that state,
   destroys what the block made, and renders the fallback block.
2. The update VM (`UpdatingVM` and `TryOpcode`): the same catch when a block renders again.
3. The renderer (`errorLoopTransaction` and the root states in `@ember/-internals/glimmer`): it
   must not stop the root when a boundary caught the error.
4. The template compiler: a syntax or a keyword for the boundary, which emits the try frame.

The source comments do not name an RFC or a PR for error boundaries. (They name
emberjs/ember.js#21681, about the cleanup after a render error.) A GitHub search on 2026-12-06,
not the source, shows this work. We did not read these pages:

- emberjs/rfcs#1235, "Add Error boundaries to template rendering" (open).
- emberjs/rfcs#513, "'Error boundaries' in Glimmer" (closed).
- glimmerjs/glimmer-vm#1501, "Error Recovery" (open).
- emberjs/ember.js#20602, "Spike error recovery integration" (open).
- emberjs/ember.js#21548, "[SPIKE] {{#try}}/{{else catch}} template error boundaries" (open).
- emberjs/ember.js#21634, "[BUGFIX release] Reset tracking state after a render error in prod"
  (open).

A shim cannot add this. It would have to change the private VM classes (`VM` is not exported)
and go back to the state of the VM after an error. That is a patch to `ember-source`, not a
shim.

## Known gaps

- The tests render in Node with SimpleDOM. No test runs in a browser or in an Embroider build.
- The package is not an Ember v2 addon. The bundler of the app must resolve the bare names
  `@glimmer/runtime` and `@glimmer/reference` to ember-source, as it does for `@ember/*`. This
  is not tested in an app build.
- `withArgs` has no Glint signature. Its type is an opaque object (`WithArgs`).

## License

MIT. See [LICENSE](https://github.com/ember-workbench/veneer/blob/main/LICENSE).
