import Application from '@ember/application'
import compatModules from '@embroider/virtual/compat-modules'
import Resolver from 'ember-resolver'
import config from './config/environment'

export default class App extends Application {
  modulePrefix = config.modulePrefix
  Resolver = Resolver.withModules(compatModules)

  // What the host gives to each engine.
  engines = {
    blog: {
      dependencies: {
        services: ['session'],
        externalRoutes: { home: 'account', item: 'item', cart: 'shop.cart' },
      },
    },
    comments: {
      dependencies: { services: ['session'], externalRoutes: { home: 'index' } },
    },
    shop: {
      dependencies: {
        // The engine calls the service `person`.
        services: [{ person: 'session' }],
        externalRoutes: { post: 'blog.post' },
      },
    },
  }
}
