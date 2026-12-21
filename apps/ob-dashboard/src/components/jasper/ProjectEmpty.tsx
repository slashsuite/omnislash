import type { ReactNode } from "react";

export function ProjectEmpty({ title, children, link }: {
  title: string;
  children: ReactNode;
  link?: { href: string; label: string } | undefined;
}) {
  return <section className="space-y-3 rounded-lg border border-current/20 p-4 text-base wrap-anywhere">
    <h2 className="text-lg font-semibold">{title}</h2>
    {children}
    {link && <a className="inline-block underline underline-offset-4" href={link.href}>{link.label}</a>}
  </section>;
}
