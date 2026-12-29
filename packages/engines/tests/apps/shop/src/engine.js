import { Engine } from '@veneer-ts/engines'

export default class ShopEngine extends Engine {
  engineName = 'shop'
  modules = import.meta.glob('./{templates,components}/**/*.gjs', { eager: true })
  dependencies = { services: ['person'], externalRoutes: ['post'] }
}
