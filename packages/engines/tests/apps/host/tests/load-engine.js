// `loadEngine` with a lazy engine of a real build. The browser test opens this page and reads the
// `<output>`. A test suite of an app calls the same functions through ember-qunit.
import { setApplication, setupContext, teardownContext } from '@ember/test-helpers'
import { loadEngine } from '@veneer-ts/engines/test-support'
import App from 'fixture-host/app'
import config from 'fixture-host/config/environment'

async function read() {
  setApplication(App.create({ ...config.APP, autoboot: false, rootElement: '#ember-testing' }))
  const context = await setupContext({})
  const engine = await loadEngine('fixture-blog')
  const result = {
    engine: engine.base.engineName,
    mountPoint: engine.mountPoint,
    isSessionOfHost: engine.lookup('service:session') === context.owner.lookup('service:session'),
    externalUrl: engine.lookup('service:router').urlForExternal('item', '42'),
  }
  await teardownContext(context)
  return result
}

const output = document.querySelector('output')
read().then(
  result => (output.value = JSON.stringify(result)),
  error => (output.value = `Error: ${error.message}`),
)
