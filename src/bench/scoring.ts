export function normalizeText(text: string) {
  return text.toLowerCase().replace(/[$*]/g, "").replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "").replace(/\s+/g, " ").trim();
}

export function scoreAnswer(answer: string, mustInclude: string[]) {
  const text = normalizeText(answer);
  const abstained = /\b(don['’]t have|do not have|not available|cannot (?:find|answer)|can['’]t (?:find|answer)|no information)\b/i.test(text);
  const coverage = !text || text === "(empty response)" || !mustInclude.length ? 0
    : mustInclude.filter(token => text.includes(normalizeText(token))).length / mustInclude.length;
  return { coverage, correct: coverage === 1, abstained };
}
