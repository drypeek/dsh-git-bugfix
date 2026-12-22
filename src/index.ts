import { useDesktopProvider } from './lib/fixer/subagent.js'
import { Fixer } from './lib/fixer.js'
import { createFixerRoutes } from './lib/http-routes.js'
import { RepoStore } from './lib/state.js'
import type { CordisContext } from './lib/types.js'

export const inject = ['connection'] as const

export function apply(ctx: CordisContext): void {
  useDesktopProvider(ctx)
  const store = new RepoStore({ ctx, logger: ctx.logger })
  const fixer = new Fixer({ ctx, store })
  for (const entry of createFixerRoutes(fixer, ctx.logger, 'desktop')) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: entry.path,
      methods: [entry.method],
      requestBody: 'buffered',
      fetch: entry.fetch,
    }), `dsh-git-bugfix: route ${entry.path}`)
  }
}
