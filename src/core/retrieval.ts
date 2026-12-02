import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const stopwords = new Set("a an and are as at be by can do does for from how i in is it me my of on or that the their this to what when which with you your".split(" "));

function tokens(text: string) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(word => !stopwords.has(word));
}

function vector(words: string[], idf: Map<string, number>) {
  const weights = new Map<string, number>();
  for (const word of words) {
    const weight = idf.get(word);
    if (weight) weights.set(word, (weights.get(word) ?? 0) + weight);
  }
  const norm = Math.hypot(...weights.values());
  for (const [word, value] of weights) weights.set(word, value / norm);
  return weights;
}

function buildIndex() {
  const directory = join(process.cwd(), "data", "kb");
  const chunks = readdirSync(directory).filter(file => file.endsWith(".md")).sort().flatMap(file => {
    const [heading, ...paragraphs] = readFileSync(join(directory, file), "utf8").trim().split(/\r?\n\s*\r?\n/);
    const title = heading.replace(/^#\s+/, "");
    return paragraphs.map(text => ({ docId: file.slice(0, -3), title, text, words: tokens(title + " " + text) }));
  });
  const idf = new Map<string, number>();
  for (const chunk of chunks) {
    for (const word of new Set(chunk.words)) idf.set(word, (idf.get(word) ?? 0) + 1);
  }
  for (const [word, frequency] of idf) idf.set(word, 1 + Math.log((1 + chunks.length) / (1 + frequency)));
  return { idf, chunks: chunks.map(({ words, ...chunk }) => ({ ...chunk, weights: vector(words, idf) })) };
}

let index: ReturnType<typeof buildIndex> | undefined;

export function retrieve(query: string, k: number) {
  index ??= buildIndex();
  const queryWeights = vector(tokens(query), index.idf);
  return index.chunks.map(({ weights, ...chunk }) => {
    let score = 0;
    for (const [word, value] of queryWeights) score += value * (weights.get(word) ?? 0);
    return { ...chunk, score };
  }).sort((a, b) => b.score - a.score).slice(0, Math.max(0, k));
}
