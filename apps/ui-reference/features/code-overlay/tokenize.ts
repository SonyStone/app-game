/** Small illustrative tokenizer, not a language parser. Tokens concatenate to the original text exactly. */
export function tokenize(text: string) {
  return Array.from(
    text.matchAll(
      /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(const|let|function|return|if|else|true|false|null)\b|\b(\d+(?:\.\d+)?)\b|([\s\S])/g
    ),
    (match) => ({
      text: match[0],
      kind: match[1] ? 'string' : match[2] ? 'keyword' : match[3] ? 'number' : 'plain'
    })
  );
}
