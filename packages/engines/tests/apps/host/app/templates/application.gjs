import { on } from '@ember/modifier';
import { LinkTo } from '@ember/routing';
import { service } from '@ember/service';
import Component from '@glimmer/component';
import { LinkToExternal } from '@veneer-ts/engines';

export default class ApplicationTemplate extends Component {
  @service session;

  signInAsGrace = () => {
    this.session.person = 'Grace';
  };

  <template>
    <nav aria-label="Host">
      <LinkTo @route="index">Home</LinkTo>
      <LinkTo @route="blog">Blog</LinkTo>
      <LinkTo @route="blog.post" @model="7">Post 7</LinkTo>
      <LinkTo @route="news">News</LinkTo>
      <LinkTo @route="shop">Shop</LinkTo>
      <LinkToExternal @route="account">Account</LinkToExternal>
    </nav>
    <button type="button" {{on "click" this.signInAsGrace}}>Sign in as Grace</button>
    <main>{{outlet}}</main>
  </template>
}
