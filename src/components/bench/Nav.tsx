"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function Nav() {
  const path = usePathname();
  return <nav className="shell bench-nav" aria-label="Main navigation">{[["/", "Dashboard"], ["/benchmark", "Benchmark"]].map(([href, label]) =>
    <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>{label}</Link>)}</nav>;
}
