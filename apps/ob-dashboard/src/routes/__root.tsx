import { createRootRoute, HeadContent, Outlet, Scripts, useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

import appCss from "../styles.css?url";
import { appShellRootClassFor } from "@slashsuite/ui-react";
import { IosStatusBarBand } from "../../../../platform/dashboard-kit/src/components/IosStatusBarBand.tsx";
import { PwaRegister } from "../../../../platform/dashboard-kit/src/components/PwaRegister.tsx";
import { BUILD_COMMIT_META } from "../../../../platform/dashboard-kit/src/lib/buildCommitMeta.ts";
import { ObFrame } from "../components/ObFrame.tsx";
import { PWA_LINKS, PWA_META, VIEWPORT } from "../lib/pwa.ts";
import { useOptionalAccount } from "../lib/use-optional-account.ts";
import { getProjectGroups } from "../server/items.ts";

const isSignIn = (path: string) => /^\/projects\/sign-in\/?$/.test(path);

export const Route = createRootRoute({
  head: () => ({
    meta: [{ charSet: "utf-8" }, { name: "viewport", content: VIEWPORT }, ...PWA_META, { title: "OmniSlash" }, BUILD_COMMIT_META],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon-32.png" },
      { rel: "icon", type: "image/png", sizes: "16x16", href: "/favicon-16.png" },
      { rel: "icon", href: "/favicon.ico", sizes: "any" },
      ...PWA_LINKS,
    ],
  }),
  loader: async ({ location }) => {
    if (isSignIn(location.pathname)) return null;
    return getProjectGroups().catch(() => null);
  },
  shellComponent: RootDocument,
  component: RootLayout,
});

function RootDocument({ children }: { children: React.ReactNode }) {
  // OS-146: the ready marker browser tests wait on (ob-ui-testing rule 2): set once React has hydrated.
  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);
  return (
    <html lang="en" className={appShellRootClassFor("dark")}>
      <head>
        <HeadContent />
      </head>
      <body>
        <IosStatusBarBand />
        {children}
        <PwaRegister appName="OmniSlash" />
        <Scripts />
      </body>
    </html>
  );
}

function RootLayout() {
  const data = Route.useLoaderData();
  const pathname = useLocation({ select: location => location.pathname });
  const session = useOptionalAccount(pathname);
  if (isSignIn(pathname)) return <Outlet />;
  return (
    <ObFrame groups={data ?? null} session={session}>
      <Outlet />
    </ObFrame>
  );
}
