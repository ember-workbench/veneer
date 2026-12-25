---
'@veneer-ts/codemod': patch
---

`add` stops when the folder of `--cwd` does not exist, and when `--path` is empty and the record
has another path. It names the JSON file that is not valid, and it accepts a folder such as `..foo`.
