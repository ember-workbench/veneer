import Route from '@ember/routing/route'

export default class PostRoute extends Route {
  model({ post_id: id }) {
    return { id }
  }
}
