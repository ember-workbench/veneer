import { Engine } from '@veneer-ts/engines'

export default class CommentsEngine extends Engine {
  engineName = 'comments'
  modules = import.meta.glob('./templates/**/*.gjs', { eager: true })
  dependencies = { services: ['session'], externalRoutes: ['home'] }
}
