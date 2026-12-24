import type { Plugin } from 'vite'
import { transformModule, type TransformOptions } from './module.js'

const templates = /\.(gjs|gts|hbs)$/

/**
 * The Vite plugin for the template literals. It runs before the other plugins (`enforce: 'pre'`),
 * so the plugins that compile the templates get stock Glimmer.
 */
export function veneerLiterals(options: TransformOptions = {}): Plugin {
  return {
    name: 'veneer:literals',
    enforce: 'pre',
    transform(code, id) {
      const path = id.split('?')[0] ?? id
      if (!templates.test(path)) {
        return null
      }
      const result = transformModule(code, path, options)
      return result.changed ? { code: result.code, map: result.map } : null
    },
  }
}

export type { TransformOptions as VeneerLiteralsOptions } from './module.js'
