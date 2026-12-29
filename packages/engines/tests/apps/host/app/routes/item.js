import Route from '@ember/routing/route'

export default class ItemRoute extends Route {
  queryParams = { tab: { refreshModel: true } }

  model({ item_id: id, tab }) {
    return { id, tab }
  }
}
