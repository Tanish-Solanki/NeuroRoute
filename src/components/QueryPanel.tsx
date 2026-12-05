"use client";

import type { MediaInput } from "@/core/media";
import { useState } from "react";
import type { Mode } from "@/lib/runState";

const examples = [
  ["Greeting", "Hello!"],
  ["Transfer fees", "If I transfer 2500 dollars internationally, how much is the fee and what is the total I pay?"],
  ["Unauthorized transfer", "Someone made an unauthorized transfer from my account, what should I do?"],
];

export function QueryPanel({ running, run, stop }: {
  running: boolean; run: (query: string, mode: Mode, demo: boolean, media?: MediaInput) => void; stop: () => void;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Mode>("adaptive");
  const [demo, setDemo] = useState(false);
  const [media, setMedia] = useState<MediaInput>();
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [loading, setLoading] = useState(false);
  async function attach(file?: File) {
    setLoading(true);
    setFileError("");
    setMedia(undefined);
    setFileName("");
    try {
      if (!file) {
        const response = await fetch("/transfer-receipt.png");
        if (!response.ok) throw new Error("Sample receipt is unavailable.");
        file = new File([await response.blob()], "Sample transfer receipt.png", {type:"image/png"});
      }
      const mediaType = file.type === "audio/x-wav" || file.type === "audio/wave" ? "audio/wav" : file.type;
      if (mediaType !== "image/png" && mediaType !== "image/jpeg" && mediaType !== "audio/wav") throw new Error("Choose a PNG, JPEG or WAV file.");
      if (file.size > 1048576) throw new Error("Choose a file of 1 MB or less.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i=0; i<bytes.length; i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
      setMedia({mediaType,data:btoa(binary)});
      setFileName(file.name);
      setQuery("What is the transfer fee and total for this amount?");
    } catch (e) { setFileError(e instanceof Error ? e.message : "Unable to open attachment."); }
    finally { setLoading(false); }
  }
  const submit = () => { if (!running && !loading && query.trim()) run(query, mode, mode === "adaptive" && demo, media); };
  return <form className="panel query-panel" onSubmit={e => { e.preventDefault(); submit(); }}>
    <h2><label htmlFor="query">Query</label></h2>
    <div className="examples"><span>Try</span>{examples.map(([label, text]) =>
      <button type="button" key={label} title={text} disabled={running || loading} onClick={() => { setQuery(text); setMedia(undefined); setFileName(""); setFileError(""); }}>{label}</button>)}</div>
    <div className="input-wrap"><textarea id="query" value={query} maxLength={500} disabled={running}
      placeholder="Ask a PayNest banking question…" onChange={e => setQuery(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }} />
      <span className="counter">{query.length} / 500</span></div>
    <fieldset className="attachment" disabled={running || loading}>
      <legend>Receipt or voice note <small>Optional</small></legend>
      <div className="examples"><label className="file-picker">Choose file<input type="file" accept="image/png,image/jpeg,audio/wav,.wav"
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void attach(file); }} /></label>
        <button type="button" onClick={() => void attach()}>Try sample receipt</button></div>
      <small>PNG, JPEG or WAV · 1 MB max. Offline mode supports the sample receipt.</small>
      {fileName && <p>{fileName === "Sample transfer receipt.png" ? <a href="/transfer-receipt.png" target="_blank" rel="noreferrer">View sample receipt</a> : fileName} <button type="button" onClick={() => {setMedia(undefined); setFileName("");}}>Remove</button></p>}
      {loading && <small role="status">Reading attachment…</small>}{fileError && <p role="alert">{fileError}</p>}
    </fieldset>
    <div className="controls"><label>Routing mode<select value={mode} disabled={running} onChange={e => setMode(e.target.value as Mode)}>
      <option value="adaptive">NeuroRoute adaptive</option><option value="fast">Always fast</option>
      <option value="standard">Always standard</option><option value="deep">Always deep (baseline)</option></select></label>
      <button className="primary" disabled={running || loading || !query.trim()}>Run query <span aria-hidden>→</span></button>
      {running && <button className="stop" type="button" onClick={stop}>Stop</button>}</div>
    {mode === "adaptive" && <div className="demo"><label><input type="checkbox" checked={demo} disabled={running} onChange={e => setDemo(e.target.checked)} /> Demo escalation</label>
      <small>Raises the required confidence to 99% on fast and standard paths.</small></div>}
  </form>;
}
