import { LinkProvider } from '@slashsuite/ui-react'
import { createRouter as createTanStackRouter, Link } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: false,
    defaultGcTime: 0,
    defaultPreloadStaleTime: 0,
    defaultViewTransition: true,



    InnerWrap: ({ children }) => (
      <LinkProvider link={(p) => <Link activeOptions={{ exact: true }} to="." {...p} />}>{children}</LinkProvider>
    ),
  })

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
