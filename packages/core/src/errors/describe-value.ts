/**
 * A value for an error message about a rejected argument: a string quoted, `null` and `undefined`
 * as written, any other value by its type. It never serializes the value, since that can throw
 * (a bigint, a cycle, a throwing `toJSON()` or getter) and so replace the error being reported
 * with another one, or run the host's code ([#239](https://github.com/losol/callis/issues/239)).
 *
 * @example
 * describeValue('Foo'); // '"Foo"'
 * describeValue(1n);    // 'a value of type bigint'
 */
export function describeValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null || value === undefined) return String(value);
  return `a value of type ${typeof value}`;
}
