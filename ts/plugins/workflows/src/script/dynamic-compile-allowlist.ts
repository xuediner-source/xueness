import { DynSyntaxKind } from "./dynamic-ast.ts";

export const FORBIDDEN_GLOBALS = new Set([
  "process", "require", "fetch", "Date", "global", "globalThis", "console", "Function", "eval",
]);

export const FORBIDDEN_PROPERTIES = new Set(["constructor", "prototype", "__proto__"]);

export const CALLBACK_ARRAY_METHODS = new Set([
  "map", "filter", "some", "every", "find", "flatMap", "reduce", "findIndex", "forEach",
]);

export const ARRAY_METHODS = new Set([
  ...CALLBACK_ARRAY_METHODS,
  "push", "flat", "join", "includes", "slice", "concat", "indexOf",
]);

export const STRING_METHODS = new Set([
  "trim", "slice", "includes", "toLowerCase", "toUpperCase", "split",
  "startsWith", "endsWith", "replace", "replaceAll", "indexOf", "substring",
]);

export const MATH_METHODS = new Set(["min", "max", "round", "floor", "ceil", "abs"]);

export const BUILTIN_CALLS = new Set([
  "JSON.parse", "JSON.stringify",
  "Promise.all", "Promise.allSettled",
  "Object.keys", "Object.values", "Object.entries",
  "Array.isArray",
  "String", "Number", "Boolean",
]);

export const PREFIX_OPERATORS = new Set<DynSyntaxKind>([
  DynSyntaxKind.ExclamationToken, DynSyntaxKind.PlusToken, DynSyntaxKind.MinusToken,
  DynSyntaxKind.PlusPlusToken, DynSyntaxKind.MinusMinusToken, DynSyntaxKind.TildeToken,
  DynSyntaxKind.TypeOfKeyword, DynSyntaxKind.VoidKeyword,
]);

const BINARY_OPERATORS = new Set<DynSyntaxKind>([
  DynSyntaxKind.EqualsToken, DynSyntaxKind.PlusEqualsToken, DynSyntaxKind.MinusEqualsToken,
  DynSyntaxKind.AsteriskEqualsToken, DynSyntaxKind.SlashEqualsToken, DynSyntaxKind.PercentEqualsToken,
  DynSyntaxKind.AsteriskAsteriskEqualsToken, DynSyntaxKind.AmpersandAmpersandEqualsToken,
  DynSyntaxKind.BarBarEqualsToken, DynSyntaxKind.QuestionQuestionEqualsToken,
  DynSyntaxKind.PlusToken, DynSyntaxKind.MinusToken, DynSyntaxKind.AsteriskToken,
  DynSyntaxKind.SlashToken, DynSyntaxKind.PercentToken, DynSyntaxKind.AsteriskAsteriskToken,
  DynSyntaxKind.EqualsEqualsToken, DynSyntaxKind.EqualsEqualsEqualsToken,
  DynSyntaxKind.ExclamationEqualsToken, DynSyntaxKind.ExclamationEqualsEqualsToken,
  DynSyntaxKind.LessThanToken, DynSyntaxKind.LessThanEqualsToken,
  DynSyntaxKind.GreaterThanToken, DynSyntaxKind.GreaterThanEqualsToken,
  DynSyntaxKind.AmpersandAmpersandToken, DynSyntaxKind.BarBarToken, DynSyntaxKind.QuestionQuestionToken,
  DynSyntaxKind.InKeyword, DynSyntaxKind.CommaToken,
]);

export function isSupportedBinaryOperator(kind: DynSyntaxKind): boolean {
  return BINARY_OPERATORS.has(kind);
}
