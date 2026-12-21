import { createFileRoute } from "@tanstack/react-router";
import { jasperEnabled } from "../server/jasper/session.ts";

export const Route = createFileRoute("/projects_/sign-in")({
  validateSearch: (search): { error?: string; returnTo?: string } => ({
    ...(search.error ? { error: "failed" } : {}),
    ...(typeof search.returnTo === "string" ? { returnTo: search.returnTo } : {}),
  }),
  loader: () => jasperEnabled(),
  component: SignIn,
});

function SignIn() {
  const enabled = Route.useLoaderData();
  const { error, returnTo } = Route.useSearch();
  return (
    <main className="mx-auto max-w-lg space-y-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Projects</h1>
      {error && <p role="alert">Sign-in failed. Try again with your Workspace account.</p>}
      {enabled ? <a className="underline" href={returnTo ? `/projects/auth/start?returnTo=${encodeURIComponent(returnTo)}` : "/projects/auth/start"}>Sign in with Google</a> : <p>Sign-in is not set up</p>}
    </main>
  );
}
