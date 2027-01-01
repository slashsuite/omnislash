import { useEffect } from "react";
import { registers, type Register } from "../../components/jasper/ScopingRegisters.tsx";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { ScopingPage, sections, type ReadinessSection } from "../../components/jasper/ScopingPage.tsx";
import { freezeJasperPackage, assignJasperEvidence, confirmJasperEvidence, getScoping, saveJasperStaffRule, saveJasperPack, saveJasperConditions, saveJasperPrivacy, saveJasperCost, saveJasperOverlap, saveJasperPlan, saveJasperMeasure, saveJasperScoping } from "../../server/jasper/scoping.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release/scoping")({
  validateSearch: (search): { owner?: string | undefined; register?: Register | undefined; section?: ReadinessSection | undefined } => {
    const register = registers.find(key => key === search.register);
    const section = sections.find(key => key === search.section);
    const owner = register === "questions" && typeof search.owner === "string" && search.owner ? search.owner : undefined;
    return { owner, section: section === "checks" ? undefined : section, register: register === "readiness" ? undefined : register };
  },
  loader: ({ params }) => getScoping({ data: { initiative: params.initiative, release: params.release } }),
  component: Scoping,
});

function Scoping() {
  const { register = "readiness", section, owner } = Route.useSearch();
  const navigate = Route.useNavigate();
  // A fragment on the initial load can arrive before Tabs listens for beforematch.
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash.startsWith("action-") && document.getElementById(hash)?.closest('[hidden]')) {
      void navigate({ search: {}, hash, replace: true });
    }
  }, [navigate]);
  const result = Route.useLoaderData();
  const router = useRouter();
  const params = Route.useParams();
  return (
    <ScopingPage
      freeze={"workspace" in result && result.view?.freeze?.canFreeze ? async latest => {
        const response = await freezeJasperPackage({ data: { ...params, workspace: result.workspace, latest } });
        if (!response.error) {
          await router.invalidate();
          await router.navigate({ to: "/projects/releases/$initiative/$release/gate", params });
        }
        return response;
      } : undefined}
      register={register}
      owner={owner}
      section={section}
      onSection={next => void navigate({ search: next === "checks" ? {} : { section: next }, resetScroll: false })}
      onRegister={next => void navigate({ search: next === "readiness" ? {} : { register: next } })}
      checkContext={"checkContext" in result ? result.checkContext : undefined}
      view={result.signedIn ? result.view : null}
      notice={"notice" in result ? result.notice : undefined}
      savePlan={"workspace" in result && result.view?.plans?.canEdit ? async change => {
        const response = await saveJasperPlan({ data: { ...change, ...params, workspace: result.workspace } });
        if (!response.error) await router.invalidate();
        return response;
      } : undefined}
      saveOverlap={"workspace" in result && result.view?.overlap?.canEdit ? async change => {
        const response = await saveJasperOverlap({ data: { ...change, ...params, workspace: result.workspace } });
        if (!response.error) await router.invalidate();
        return response;
      } : undefined}
      savePrivacy={"workspace" in result && result.view?.productPrivacy?.canEdit ? async change => {
        const response = await saveJasperPrivacy({ data: { ...change, ...params, workspace: result.workspace } });
        if (!response.error) await router.invalidate();
        return response;
      } : undefined}
      saveCost={"workspace" in result && result.view?.cost?.canEdit ? async change => {
        const response = await saveJasperCost({ data: { ...change, ...params, workspace: result.workspace } });
        if (!response.error) await router.invalidate();
        return response;
      } : undefined}
      saveStaffRule={"workspace" in result && result.view?.staffRules?.available &&
        (result.view.staffRules.sr1.canConfirmDeletion || result.view.staffRules.sr4.canRecord ||
          result.view.staffRules.sr4.canSetDate || result.view.staffRules.sr4.canApprove) ? async change => {
        const response = await saveJasperStaffRule({ data: { ...change, ...params, workspace: result.workspace } });
        if (!response.error) await router.invalidate();
        return response;
      } : undefined}
      savePack={"workspace" in result && result.view?.pack?.available &&
        (result.view.pack.canRecord || result.view.pack.items.some(item => item.canCheck)) ? async change => {
        const response = await saveJasperPack({ data: { ...change, ...params, workspace: result.workspace } });
        if (!response.error) await router.invalidate();
        return response;
      } : undefined}
      evidenceActions={"workspace" in result && result.view?.evidence ? {
        ...("owners" in result && result.view.plans?.canEdit && {
          owners: result.owners,
          assign: async change => {
            const response = await assignJasperEvidence({ data: { ...change, ...params, workspace: result.workspace } });
            if (!response.error) await router.invalidate();
            return response;
          },
        }),
        confirm: async change => {
          const response = await confirmJasperEvidence({ data: { ...change, ...params, workspace: result.workspace } });
          if (!response.error) await router.invalidate();
          return response;
        },
      } : undefined}
      saveConditions={"workspace" in result && result.view?.conditions?.canEdit ? async change => {
        const response = await saveJasperConditions({ data: { ...change, ...params, workspace: result.workspace } });
        if (!response.error) await router.invalidate();
        return response;
      } : undefined}
      measures={
        "measureRoles" in result && result.signedIn && result.view?.measure
          ? {
              ...result.measureRoles,
              save: async (change) => {
                const { error } = await saveJasperMeasure({
                  data: { ...change, ...params, workspace: result.workspace, revision: result.view!.measure!.revision },
                });
                if (error) throw new Error(error);
                await router.invalidate();
              },
            }
          : undefined
      }
      editor={
        "records" in result
          ? {
              records: result.records,
              save: (change) =>
                saveJasperScoping({
                  data: {
                    ...change,
                    initiative: params.initiative,
                    release: params.release,
                    workspace: result.workspace,
                  },
                }),
              reload: () => router.invalidate(),
            }
          : undefined
      }
    />
  );
}
