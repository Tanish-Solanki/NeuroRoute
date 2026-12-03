export function MockBanner({ mock }: { mock: boolean }) {
  return mock ? <aside className="bg-amber-200 p-3 text-center font-semibold text-amber-950">MOCK MODE: replies are simulated, not real model output</aside> : null;
}
