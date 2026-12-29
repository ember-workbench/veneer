// The Harnessed harnesses of the engine tests. They read the page as a user sees it: by role and
// by name. The same harness runs on happy-dom (the unit tests) and in Chromium (`tests/browser`).
//
// The decorators are applied as calls: Node runs `tests/browser` with type stripping, which does
// not transform decorators.
import { ComponentHarness, Harness, role } from '@harnessed-ts/core'

const host = (options: Parameters<typeof Harness>[0]) => (target: typeof ComponentHarness) =>
  Harness(options)(target, {} as ClassDecoratorContext)

/** A link of the page: `<LinkTo>` or `<LinkToExternal>`. */
export class LinkHarness extends ComponentHarness {
  /** The text of the link. */
  async text(): Promise<string> {
    return this.self.text()
  }

  /** The URL of the link, as the page has it. `null` for a link with no URL. */
  async href(): Promise<string | null> {
    return this.self.attribute('href')
  }

  /** True when the link has the class `active`. */
  async isActive(): Promise<boolean> {
    return ((await this.self.attribute('class')) ?? '').split(/\s+/).includes('active')
  }

  /** Clicks the link. */
  async follow(): Promise<void> {
    await this.self.click()
  }

  /** The link with the text `text`. Refuses a text that no link has. */
  async named(text: string): Promise<this> {
    const [found] = await this.filter(async link => (await link.text()) === text)
    if (!found) throw new Error(`LinkHarness: no link "${text}" on the page`)
    return found
  }
}
host({ host: role('link') })(LinkHarness)
