import { Suspense } from "react";
import { connection } from "next/server";
import { Dashboard } from "@/components/Dashboard";
import { MockBanner } from "@/components/MockBanner";

async function RuntimeBanner() {
  await connection();
  return <MockBanner mock={process.env.LLM_MOCK === "1"} />;
}

export default function Home() {
  return <><Suspense fallback={null}><RuntimeBanner /></Suspense><Dashboard /></>;
}
