// The Vite config of the app blueprint of Ember: https://github.com/ember-cli/ember-app-blueprint
import { classicEmberSupport, ember, extensions } from '@embroider/vite'
import { babel } from '@rollup/plugin-babel'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [classicEmberSupport(), ember(), babel({ babelHelpers: 'runtime', extensions })],
})
