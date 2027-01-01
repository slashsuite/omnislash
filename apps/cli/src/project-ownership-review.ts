import { isDeepStrictEqual } from "node:util";

type Workspace = "test" | "live";
type Project = { workspace: Workspace; key: string; title: string; business: string };
type Identity = { kind: "personal"; id: number } | { kind: "organization"; id: string };
type Owner = Identity & { name: string; handle: string };
type Unresolved = { kind: "unresolved" };
type Choice = { key: string } & (Identity | Unresolved);

export type OwnershipSnapshot = {
  workspace: Workspace;
  projects: readonly Project[];
  catalog: readonly Owner[];
  choices: readonly Choice[];
};

type Preview = {
  workspace: Workspace;
  rows: (Project & { owner: Owner | Unresolved })[];
};

function nonblank(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function validIdentity(owner: Identity): boolean {
  return owner.kind === "personal"
    ? Number.isSafeInteger(owner.id) && owner.id > 0
    : owner.kind === "organization" && nonblank(owner.id);
}

function indexOwners(catalog: readonly Owner[]) {
  // Numeric person IDs and text organization keys occupy separate Map entries.
  const owners = new Map<number | string, Owner>();
  const handles = { personal: new Set<string>(), organization: new Set<string>() };
  for (const entry of catalog) {
    const { kind, id, name, handle } = entry;
    if (!validIdentity(entry) || owners.has(id) || !nonblank(name)
      || typeof handle !== "string" || !/^@[^@\s]+$/u.test(handle)) {
      throw new Error("Invalid owner catalog entry");
    }
    const folded = handle.toUpperCase().toLowerCase();
    if (handles[kind].has(folded)) throw new Error("Ambiguous owner handle");
    handles[kind].add(folded);
    owners.set(id, entry);
  }
  return owners;
}

function resolve(choice: Choice, owners: Map<number | string, Owner>): Owner | Unresolved {
  const fields = Reflect.ownKeys(choice);
  if (!fields.includes("key") || !fields.includes("kind")) throw new Error("Invalid choice fields");
  if (choice.kind === "unresolved" && fields.length === 2) return { kind: "unresolved" };
  if (choice.kind !== "unresolved" && fields.length === 3 && fields.includes("id") && validIdentity(choice)) {
    const owner = owners.get(choice.id);
    if (owner) {
      const { name, handle } = owner;
      return owner.kind === "personal"
        ? { kind: "personal", id: owner.id, name, handle }
        : { kind: "organization", id: owner.id, name, handle };
    }
  }
  throw new Error("Invalid or unknown ownership choice");
}

/** The caller supplies the complete unmapped project set for one workspace. */
export function previewProjectOwnership({ workspace, projects, catalog, choices }: OwnershipSnapshot): Preview {
  if ((workspace !== "test" && workspace !== "live")
    || !Array.isArray(projects) || !Array.isArray(catalog) || !Array.isArray(choices)) {
    throw new Error("Invalid ownership snapshot");
  }
  const owners = indexOwners(catalog);
  const pending = new Map<string, Choice>();
  for (const choice of choices) {
    if (pending.has(choice.key)) throw new Error("Duplicate project choice");
    pending.set(choice.key, choice);
  }

  const rows: Preview["rows"] = [];
  for (const { workspace: scope, key, title, business } of projects) {
    if (scope !== workspace || !nonblank(key) || typeof title !== "string" || typeof business !== "string") {
      throw new Error("Invalid project snapshot");
    }
    const choice = pending.get(key);
    if (!choice) throw new Error("Missing choice or duplicate project");
    pending.delete(key);
    rows.push({ workspace, key, title, business, owner: resolve(choice, owners) });
  }
  if (pending.size) throw new Error("Choice outside the project set");
  rows.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return { workspace, rows };
}

/** Compare only. A false result requires fresh review of the entire batch. */
export function recheckProjectOwnership(original: Preview, fresh: OwnershipSnapshot): boolean {
  try {
    return isDeepStrictEqual(original, previewProjectOwnership(fresh));
  } catch {
    return false;
  }
}
