import { z } from "zod";
import { callLLM } from "./llm";

export const MediaInput = z.object({
  mediaType: z.enum(["image/png", "image/jpeg", "audio/wav"]),
  data: z.string().min(4).max(1398104).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).refine(input => {
  const bytes = Buffer.from(input.data, "base64");
  if (bytes.length > 1048576 || bytes.toString("base64") !== input.data) return false;
  if (input.mediaType === "image/png") return bytes.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"));
  if (input.mediaType === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WAVE";
}, "Unsupported or invalid media");
export type MediaInput = z.infer<typeof MediaInput>;

const transfer = z.object({ amountUsd: z.number().positive().max(1e9), kind: z.enum(["international","domestic"]) });
const instruction = "Extract the USD transfer principal and transfer type from this receipt or spoken transfer description. Return JSON with amountUsd (number) and kind (international or domestic). If either is unclear or the currency is not USD, return null.";

export async function readTransfer(input: MediaInput) {
  const {text,...metrics} = await callLLM({tier:"large", prompt:instruction, media:input, temperature:0, maxTokens:100});
  let extracted: unknown;
  try { extracted = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/, "")); }
  catch { extracted = null; }
  const parsed = transfer.safeParse(extracted);
  if (!parsed.success) throw new Error("Could not identify a USD transfer amount and type. Enter the details as text.");
  return { ...parsed.data, metrics };
}
