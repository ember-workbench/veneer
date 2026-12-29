export default function () {
  this.route('post', { path: '/posts/:post_id' })
  // An engine in an engine.
  this.mount('fixture-comments', { as: 'comments', path: '/comments' })
}
