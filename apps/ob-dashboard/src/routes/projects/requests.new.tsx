import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { warning } from "../../lib/intake-warning.ts";
import { createJasperRequest, saveJasperRequest } from "../../server/jasper/intake.ts";

export const Route = createFileRoute("/projects/requests/new")({ component: () => <NewRequest workspace="live" /> });

const fields = [
  ["title", "Title"], ["business", "Business"],
  ["problem", "What goes wrong today?"], ["whoToday", "Who handles it and which tools do they use?"],
  ["volume", "About how many items per day or week?"], ["timePerItem", "Time per item (optional)"],
  ["success", "How will you know it works?"], ["safeExample", "Give an example using made-up details"],
] as const;

export function NewRequest({ workspace }: { workspace: "live" | "test" }) {
  return <RequestForm workspace={workspace} />;
}

type Edit = Parameters<typeof saveJasperRequest>[0]["data"];

export function RequestForm({ workspace, edit, onClose }: {
  workspace: "live" | "test";
  edit?: Edit;
  onClose?: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    setSaving(true);
    setError("");
    try {
      const fields = {
        title: value("title"), business: value("business"), problem: value("problem"), whoToday: value("whoToday"),
        volume: value("volume"), timePerItem: value("timePerItem"), success: value("success"), safeExample: value("safeExample"),
      };
      const result = edit
        ? await saveJasperRequest({ data: { ...edit, fields } })
        : await createJasperRequest({ data: { workspace, ...fields } });
      if (!result) return setError("Sign in again to save this request.");
      if ("error" in result) return setError(result.error);
      if ("revision" in result) return await onClose?.();
      await navigate({ to: "/projects/releases/$initiative/$release/intake", params: { initiative: result.key, release: "R1" } });
    } catch {
      setError("Could not confirm the save. Check your connection.");
    } finally {
      setSaving(false);
    }
  }
  const Container = edit ? "section" : "main";
  return (
    <Container className={edit ? "space-y-5" : "mx-auto max-w-4xl space-y-5 px-5 py-8 text-base"}>
      {edit ? <h2 className="text-2xl font-semibold">Edit request</h2> : <>
        <a className="text-blue-300 hover:underline" href={workspace === "test" ? "/projects/test" : "/projects"}>Projects</a>
        <h1 className="text-3xl font-semibold">New request</h1>
      </>}
      <form className="grid gap-5 rounded-xl border border-slate-700 bg-slate-900 p-6 md:grid-cols-2" onSubmit={submit}>
        {fields.map(([name, label]) => {
          const Control = ["problem", "whoToday", "success", "safeExample"].includes(name) ? "textarea" : "input";
          return (
            <label key={name} className="flex flex-col gap-2">
              <span>{label}{name !== "timePerItem" && <span className="text-amber-300"> *</span>}</span>
              <Control className="mt-auto rounded-md border border-slate-600 bg-slate-800 px-3 py-2 focus:outline-blue-300"
                name={name} defaultValue={edit?.fields[name]} disabled={saving} required={name !== "timePerItem"} />
            </label>
          );
        })}
        <p className="text-amber-200 md:col-span-2">{warning}</p>
        {error && <p role="alert" className="text-red-300 md:col-span-2">{error}</p>}
        <button disabled={saving} className="cursor-pointer justify-self-start rounded-md bg-blue-300 px-6 py-2 font-semibold text-slate-950 disabled:opacity-50">
          {saving ? "Saving…" : "Save"}
        </button>
        {edit && <button type="button" disabled={saving} onClick={onClose} className="cursor-pointer justify-self-start text-blue-300">Cancel</button>}
      </form>
    </Container>
  );
}
