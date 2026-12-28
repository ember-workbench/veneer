# Contributing

## Skillsaw setup

Use Node.js 24.11.1 and the pnpm version in [package.json](package.json).
Run these steps from the repository root in a fresh checkout.
Git tracks the [project configuration](.skillsaw/config.json) and ignores the local skills and rules.

1. Install the development dependencies.

   ```sh
   pnpm install --frozen-lockfile
   ```

2. Copy the Skillsaw skills and rules into the checkout.

   ```sh
   pnpm exec skillsaw install
   ```

3. Make sure that Skillsaw shows `Veneer` as the project name.

   ```sh
   pnpm exec skillsaw livery show
   ```
