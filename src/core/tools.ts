export function calculate(expression: string): number {
  const input = expression.trim();
  if (!input) throw new Error("Empty expression");
  if (/[^\d.,+*/%()\s-]/.test(input)) throw new Error("Invalid character in expression");
  let position = 0;

  function take(token: string) {
    while (position < input.length && /\s/.test(input[position])) position++;
    if (!input.startsWith(token, position)) return false;
    position += token.length;
    return true;
  }

  function factor(): number {
    if (take("-")) return -factor();
    let value: number;
    if (take("(")) {
      value = sum();
      if (!take(")")) throw new Error("Unbalanced parentheses");
    } else {
      const number = /^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)/.exec(input.slice(position));
      if (!number) throw new Error("Expected a number or parenthesized expression");
      position += number[0].length;
      value = Number(number[0].replaceAll(",", ""));
    }
    return take("%") ? value / 100 : value;
  }

  function product() {
    let value = factor();
    for (;;) {
      if (take("*")) value *= factor();
      else if (take("/")) {
        const divisor = factor();
        if (divisor === 0) throw new Error("Division by zero");
        value /= divisor;
      } else return value;
    }
  }

  function sum() {
    let value = product();
    for (;;) {
      if (take("+")) value += product();
      else if (take("-")) value -= product();
      else return value;
    }
  }

  const result = sum();
  if (input[position] === ")") throw new Error("Unbalanced parentheses");
  if (position !== input.length) throw new Error("Unexpected token in expression");
  if (!Number.isFinite(result)) throw new Error("Result exceeds the numeric range");
  return result;
}

export function extractCalcRequests(text: string): string[] {
  return text.split(/\r?\n/).flatMap(line => {
    const match = /^CALC:[ \t]*(.+)$/.exec(line.trim());
    return match ? [match[1].trim()] : [];
  });
}
