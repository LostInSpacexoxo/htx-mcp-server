import { Decimal } from 'decimal.js';
export const D = Decimal.clone({ precision: 256 });
export class ToolError extends Error {
}
export function check(condition, message) {
    if (!condition)
        throw new ToolError(message);
}
export const decimalPattern = /^\d+(?:\.\d+)?$/;
export function amount(value, label, allowZero = false) {
    check(typeof value === 'string' || typeof value === 'number', 'Missing ' + label);
    const text = String(value);
    check(text.length <= 81 && /^\d+(?:\.\d+)?(?:e[+-]?\d{1,3})?$/i.test(text), 'Invalid ' + label);
    const n = new D(text);
    check(n.dp() <= 40 && n.lt('1e40') && (allowZero || n.gt(0)), 'Invalid ' + label);
    return n;
}
