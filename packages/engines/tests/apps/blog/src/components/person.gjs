import { service } from '@ember/service';
import Component from '@glimmer/component';

export default class Person extends Component {
  @service session;

  <template><p role="status">{{this.session.person}} reads the blog</p></template>
}
