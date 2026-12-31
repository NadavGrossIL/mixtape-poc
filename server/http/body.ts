// A text field of a JSON body: its trimmed text, "" when it is missing, and null
// when it is something other than text. Not String(value): that turns {} into
// "[object Object]", and a run was paid for to curate it.
export function textField(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value.trim() : null;
}
