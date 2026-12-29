import { on } from '@ember/modifier';
import { service } from '@ember/service';
import Component from '@glimmer/component';

export default class Leave extends Component {
  // The class Engine registers this service: EngineRouterService.
  @service router;

  leave = () => this.router.transitionToExternal('home');
  openPost = () => this.router.transitionTo('post', '3');

  <template>
    <button type="button" {{on "click" this.leave}}>Leave the blog</button>
    <button type="button" {{on "click" this.openPost}}>Open post 3</button>
  </template>
}
