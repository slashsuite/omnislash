import { createFileRoute } from "@tanstack/react-router";
import { jasperEnabled } from "../server/jasper/session.ts";

export const Route = createFileRoute("/jasper_/sign-in")({
  validateSearch: (search): { error?: string } => search.error ? { error: "failed" } : {},
  loader: () => jasperEnabled(),
  component: SignIn,
});

function SignIn() {
  const enabled = Route.useLoaderData();
  const { error } = Route.useSearch();
  return (
    <main className="mx-auto max-w-lg space-y-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Jasper</h1>
      {error && <p role="alert">Sign-in failed. Try again with your Workspace account.</p>}
      {enabled ? <a className="underline" href="/jasper/auth/start">Sign in with Google</a> : <p>Sign-in is not set up</p>}
    </main>
  );
}
