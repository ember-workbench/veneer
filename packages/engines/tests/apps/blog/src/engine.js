import { Engine } from '@veneer-ts/engines'

export default class BlogEngine extends Engine {
  engineName = 'blog'
  modules = import.meta.glob('./{controllers,routes,templates}/**/*.{js,gjs}', { eager: true })
  dependencies = { services: ['session'], externalRoutes: ['home', 'item', 'cart'] }
}
