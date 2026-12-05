import type { JsonSchema } from "@xueness/contracts";
import {
  DynSyntaxKind, forEachChild,
  type DynCallExpression, type DynInterfaceDeclaration, type DynNode, type DynSourceFile,
  type DynTypeAliasDeclaration, type DynTypeElement, type DynTypeNode,
} from "./dynamic-ast.ts";
import type { DynamicDiagnostic } from "./dynamic-types.ts";

type TypeDeclaration = DynInterfaceDeclaration | DynTypeAliasDeclaration;
type ExtensibleSchema = Omit<JsonSchema, "additionalProperties"> & { anyOf?: JsonSchema[]; additionalProperties?: boolean | JsonSchema };

function asSchema(schema: ExtensibleSchema): JsonSchema {
  return schema as unknown as JsonSchema;
}

function namedType(type: DynTypeNode): string | undefined {
  return type.kind === DynSyntaxKind.TypeReference && type.typeName.kind === DynSyntaxKind.Identifier
    ? type.typeName.text
    : undefined;
}

export function synthesizeDynamicSchemas(
  sourceFile: DynSourceFile,
  diagnostics: DynamicDiagnostic[],
  askSiteStarts?: ReadonlySet<number>,
): Map<number, JsonSchema> {
  const declarations = new Map<string, TypeDeclaration>();
  const resolving = new Set<string>();
  const cache = new Map<string, JsonSchema>();
  const schemas = new Map<number, JsonSchema>();

  const report = (node: DynNode, message: string): void => {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.start);
    diagnostics.push({ code: "DYN_UNSUPPORTED_TYPE", message, line: line + 1, column: character + 1 });
  };

  for (const statement of sourceFile.statements) {
    if (statement.kind === DynSyntaxKind.InterfaceDeclaration || statement.kind === DynSyntaxKind.TypeAliasDeclaration) {
      if (declarations.has(statement.name.text)) report(statement.name, `Duplicate type declaration '${statement.name.text}'.`);
      else declarations.set(statement.name.text, statement);
    }
  }

  const resolveName = (name: string, at: DynNode): JsonSchema | undefined => {
    if (resolving.has(name)) {
      report(at, `Circular type '${name}' is not supported.`);
      return undefined;
    }
    const cached = cache.get(name);
    if (cached) return cached;
    const declaration = declarations.get(name);
    if (!declaration) {
      report(at, `Unknown type '${name}'.`);
      return undefined;
    }
    if (declaration.typeParameters?.length) {
      report(declaration, `Generic declaration '${name}' is not supported.`);
      return undefined;
    }
    const diagnosticCount = diagnostics.length;
    resolving.add(name);
    const schema = declaration.kind === DynSyntaxKind.InterfaceDeclaration
      ? interfaceSchema(declaration)
      : visitType(declaration.type);
    resolving.delete(name);
    if (schema && diagnostics.length === diagnosticCount) cache.set(name, schema);
    return diagnostics.length === diagnosticCount ? schema : undefined;
  };

  const objectSchema = (members: readonly DynTypeElement[], at: DynNode, bases: JsonSchema[] = []): JsonSchema | undefined => {
    const properties: Record<string, JsonSchema> = {};
    const required = new Set<string>();
    for (const base of bases) {
      if (base.type !== "object" || !base.properties) {
        report(at, "Interface extends must name an object interface or alias.");
        continue;
      }
      Object.assign(properties, base.properties);
      for (const name of base.required ?? []) required.add(name);
    }
    for (const member of members) {
      if (member.kind !== DynSyntaxKind.PropertySignature || !member.type || !member.name ||
          (member.name.kind !== DynSyntaxKind.Identifier && member.name.kind !== DynSyntaxKind.StringLiteral && member.name.kind !== DynSyntaxKind.NumericLiteral)) {
        report(member, "Only named, typed properties are supported in object types.");
        continue;
      }
      const name = member.name.text;
      const propertySchema = visitType(member.type);
      if (!propertySchema) continue;
      properties[name] = propertySchema;
      if (!member.questionToken) required.add(name);
      else required.delete(name);
    }
    return { type: "object", properties, required: [...required], additionalProperties: false };
  };

  const literalValue = (type: DynTypeNode): { kind: "string" | "number" | "boolean" | "null"; value: unknown } | undefined => {
    if (type.kind !== DynSyntaxKind.LiteralType) return undefined;
    const literal = type.literal;
    if (literal.kind === DynSyntaxKind.StringLiteral || literal.kind === DynSyntaxKind.NoSubstitutionTemplateLiteral) return { kind: "string", value: literal.text };
    if (literal.kind === DynSyntaxKind.NumericLiteral) return { kind: "number", value: Number(literal.text.replaceAll("_", "")) };
    if (literal.kind === DynSyntaxKind.TrueKeyword) return { kind: "boolean", value: true };
    if (literal.kind === DynSyntaxKind.FalseKeyword) return { kind: "boolean", value: false };
    if (literal.kind === DynSyntaxKind.NullKeyword) return { kind: "null", value: null };
    if (literal.kind === DynSyntaxKind.PrefixUnaryExpression &&
        (literal.operator === DynSyntaxKind.MinusToken || literal.operator === DynSyntaxKind.PlusToken) &&
        literal.operand.kind === DynSyntaxKind.NumericLiteral) {
      const value = Number(literal.operand.text.replaceAll("_", "")) * (literal.operator === DynSyntaxKind.MinusToken ? -1 : 1);
      return { kind: "number", value };
    }
    return undefined;
  };

  const visitType = (type: DynTypeNode): JsonSchema | undefined => {
    switch (type.kind) {
      case DynSyntaxKind.StringKeyword: return { type: "string" };
      case DynSyntaxKind.NumberKeyword: return { type: "number" };
      case DynSyntaxKind.BooleanKeyword: return { type: "boolean" };
      case DynSyntaxKind.NullKeyword: return { type: "null" };
      case DynSyntaxKind.AnyKeyword:
      case DynSyntaxKind.UnknownKeyword:
      case DynSyntaxKind.NeverKeyword:
        report(type, `${type.kind.replace("Keyword", "")} types are not supported.`);
        return undefined;
      default: break;
    }

    if (type.kind === DynSyntaxKind.LiteralType) {
      const literal = literalValue(type);
      if (!literal) {
        report(type, "Only string, number, boolean, and null literal types are supported.");
        return undefined;
      }
      return { type: literal.kind, const: literal.value };
    }
    if (type.kind === DynSyntaxKind.UnionType) {
      const members = type.types;
      const literalMembers = members.map(literalValue);
      if (literalMembers.every((item) => item !== undefined)) {
        const values = literalMembers.map((item) => item!.value);
        const kinds = [...new Set(literalMembers.map((item) => item!.kind))];
        if (kinds.length === 1) return { type: kinds[0], enum: [...new Set(values)] };
      }
      const branches = members.map(visitType);
      if (branches.some((item) => !item)) return undefined;
      return asSchema({ anyOf: branches as JsonSchema[] });
    }
    if (type.kind === DynSyntaxKind.ArrayType) {
      const item = visitType(type.elementType);
      return item ? { type: "array", items: item } : undefined;
    }
    if (type.kind === DynSyntaxKind.TypeLiteral) return objectSchema(type.members, type);
    if (type.kind === DynSyntaxKind.FunctionType || type.kind === DynSyntaxKind.ConstructorType) {
      report(type, "Function types are not supported.");
      return undefined;
    }
    if (type.kind === DynSyntaxKind.TypeReference) {
      const name = namedType(type);
      if (!name) {
        report(type, "Qualified type names are not supported.");
        return undefined;
      }
      if (name === "Date" || name === "Function") {
        report(type, `Type '${name}' is not supported.`);
        return undefined;
      }
      if (name === "Array") {
        if (type.typeArguments?.length !== 1) {
          report(type, "Array<T> requires exactly one type argument.");
          return undefined;
        }
        const item = visitType(type.typeArguments[0]!);
        return item ? { type: "array", items: item } : undefined;
      }
      if (name === "Record") {
        if (type.typeArguments?.length !== 2 || type.typeArguments[0]?.kind !== DynSyntaxKind.StringKeyword) {
          report(type, "Only Record<string, T> is supported.");
          return undefined;
        }
        const value = visitType(type.typeArguments[1]!);
        return value ? asSchema({ type: "object", additionalProperties: value }) : undefined;
      }
      if (type.typeArguments?.length) {
        report(type, `Type arguments on '${name}' are not supported.`);
        return undefined;
      }
      return resolveName(name, type);
    }
    report(type, `Type syntax '${type.kind}' is not supported.`);
    return undefined;
  };

  // Bind mutual references to the resolver without relying on TypeScript program checking.
  const interfaceSchema = (declaration: DynInterfaceDeclaration): JsonSchema | undefined => {
    const bases: JsonSchema[] = [];
    for (const heritage of declaration.heritageClauses ?? []) {
      if (heritage.token !== DynSyntaxKind.ExtendsKeyword) {
        report(heritage, "Only interface extends clauses are supported.");
        continue;
      }
      for (const type of heritage.types) {
        if (type.expression.kind !== DynSyntaxKind.Identifier || type.typeArguments?.length) {
          report(type, "Interface extends must name a non-generic type.");
          continue;
        }
        const base = resolveName(type.expression.text, type);
        if (base) bases.push(base);
      }
    }
    return objectSchema(declaration.members, declaration, bases);
  };

  const findAskTypes = (node: DynNode): void => {
    if (node.kind === DynSyntaxKind.CallExpression) {
      const call = node as DynCallExpression;
      if (isAskCall(call) || askSiteStarts?.has(call.start) === true) {
        if (call.typeArguments?.length === 1) {
          const diagnosticCount = diagnostics.length;
          const schema = visitType(call.typeArguments[0]!);
          if (schema && diagnostics.length === diagnosticCount) schemas.set(call.start, schema);
        } else if ((call.typeArguments?.length ?? 0) > 1) {
          report(call, "ask<T> accepts one schema type argument.");
        }
      }
    }
    forEachChild(node, findAskTypes);
  };

  for (const declaration of declarations.values()) resolveName(declaration.name.text, declaration);
  findAskTypes(sourceFile);
  return schemas;
}

function isAskCall(node: DynCallExpression): boolean {
  const expression = node.expression;
  if (expression.kind === DynSyntaxKind.Identifier) return expression.text === "ask";
  if (expression.kind !== DynSyntaxKind.PropertyAccessExpression || expression.name.text !== "ask") return false;
  return !expression.questionDotToken || expression.questionDotToken.kind === DynSyntaxKind.QuestionDotToken;
}
