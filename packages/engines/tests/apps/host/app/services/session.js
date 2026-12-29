import { tracked } from '@glimmer/tracking'
import Service from '@ember/service'

export default class SessionService extends Service {
  @tracked person = 'Ada'
}
