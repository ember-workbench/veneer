# @veneer-ts/ssr

## 0.1.1

No changes in this release.

## 0.1.0

### Minor Changes

- 8c16927: Add `createSidecarHandler`: the request handler of the render sidecar, with no server. Use it
  where the platform gives the request and the response, such as a Node function on Vercel.
  `createSidecar` uses it, and its routes do not change.

### Patch Changes

- e64e22f: The homepage and the docs links are now on https://ember-workbench.dev/.
