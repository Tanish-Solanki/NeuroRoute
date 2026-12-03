import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Nav } from "@/components/bench/Nav";
import "./globals.css";

export const metadata: Metadata = {
  title: "NeuroRoute",
  description: "Adaptive AI router that gives every request the compute it needs.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><Nav />{children}</body>
    </html>
  );
}
