import { service } from '@ember/service';
import Component from '@glimmer/component';

export default class Buyer extends Component {
  // The host gives its service `session` with this name.
  @service person;

  <template><p role="status">{{this.person.person}} buys in the shop</p></template>
}
