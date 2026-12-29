import EmbroiderRouter from '@embroider/router'
import config from './config/environment'

export default class Router extends EmbroiderRouter {
  location = config.locationType
  rootURL = config.rootURL
}

Router.map(function () {
  this.route('account')
  this.route('item', { path: '/items/:item_id' })
  // The first argument is the name of the package of the engine.
  this.mount('fixture-blog', { as: 'blog', path: '/blog' })
  // The same engine at a second mount point.
  this.mount('fixture-blog', { as: 'news', path: '/news' })
  this.mount('@fixture/shop', { as: 'shop', path: '/shop' })
})
