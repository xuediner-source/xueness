/** Source position helpers and generic child traversal for dynamic workflow ASTs. */
import { DynSyntaxKind, type DynNode, type DynSourceFile } from "./dynamic-ast.ts";

export function nodeText(node: DynNode, sourceFile: DynSourceFile): string {
  return sourceFile.text.slice(node.start, node.end);
}

export function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) i += 1;
      starts.push(i + 1);
    } else if (ch === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function lineAndCharOf(lineStarts: readonly number[], pos: number): { line: number; character: number } {
  const clamped = Math.max(0, pos);
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lineStarts[mid]! <= clamped) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: clamped - lineStarts[lo]! };
}

/** Visits direct AST child nodes for schema discovery and type validation. */
export function forEachChild(node: DynNode, visit: (child: DynNode) => void): void {
  const each = (items: readonly DynNode[] | undefined): void => {
    if (!items) return;
    for (const item of items) visit(item);
  };
  const opt = (child: DynNode | undefined): void => { if (child) visit(child); };
  const n = node as unknown as Record<string, unknown>;
  switch (node.kind) {
    case DynSyntaxKind.SourceFile:
    case DynSyntaxKind.Block: each(n.statements as readonly DynNode[]); return;
    case DynSyntaxKind.VariableStatement: opt(n.declarationList as DynNode); return;
    case DynSyntaxKind.VariableDeclarationList: each(n.declarations as readonly DynNode[]); return;
    case DynSyntaxKind.VariableDeclaration: opt(n.name as DynNode); opt(n.type as DynNode); opt(n.initializer as DynNode); return;
    case DynSyntaxKind.ExpressionStatement:
    case DynSyntaxKind.ReturnStatement:
    case DynSyntaxKind.ParenthesizedExpression:
    case DynSyntaxKind.TypeOfExpression:
    case DynSyntaxKind.VoidExpression:
    case DynSyntaxKind.DeleteExpression:
    case DynSyntaxKind.AwaitExpression:
    case DynSyntaxKind.NonNullExpression:
    case DynSyntaxKind.SpreadElement:
    case DynSyntaxKind.SpreadAssignment:
    case DynSyntaxKind.ComputedPropertyName: opt(n.expression as DynNode); return;
    case DynSyntaxKind.IfStatement: opt(n.expression as DynNode); opt(n.thenStatement as DynNode); opt(n.elseStatement as DynNode); return;
    case DynSyntaxKind.ForStatement: opt(n.initializer as DynNode); opt(n.condition as DynNode); opt(n.incrementor as DynNode); opt(n.statement as DynNode); return;
    case DynSyntaxKind.ForOfStatement:
    case DynSyntaxKind.ForInStatement: opt(n.initializer as DynNode); opt(n.expression as DynNode); opt(n.statement as DynNode); return;
    case DynSyntaxKind.WhileStatement: opt(n.expression as DynNode); opt(n.statement as DynNode); return;
    case DynSyntaxKind.DoStatement: opt(n.statement as DynNode); opt(n.expression as DynNode); return;
    case DynSyntaxKind.SwitchStatement: opt(n.expression as DynNode); each((n.caseBlock as { clauses?: readonly DynNode[] })?.clauses); return;
    case DynSyntaxKind.CaseClause: opt(n.expression as DynNode); each(n.statements as readonly DynNode[]); return;
    case DynSyntaxKind.DefaultClause: each(n.statements as readonly DynNode[]); return;
    case DynSyntaxKind.TryStatement: opt(n.tryBlock as DynNode); opt(n.catchClause as DynNode); opt(n.finallyBlock as DynNode); return;
    case DynSyntaxKind.CatchClause: opt(n.variableDeclaration as DynNode); opt(n.block as DynNode); return;
    case DynSyntaxKind.InterfaceDeclaration: each(n.heritageClauses as readonly DynNode[]); each(n.members as readonly DynNode[]); return;
    case DynSyntaxKind.TypeAliasDeclaration: opt(n.type as DynNode); return;
    case DynSyntaxKind.HeritageClause: each(n.types as readonly DynNode[]); return;
    case DynSyntaxKind.ExpressionWithTypeArguments: opt(n.expression as DynNode); each(n.typeArguments as readonly DynNode[]); return;
    case DynSyntaxKind.ArrayBindingPattern:
    case DynSyntaxKind.ObjectBindingPattern:
    case DynSyntaxKind.ArrayLiteralExpression:
    case DynSyntaxKind.CommaListExpression:
    case DynSyntaxKind.TupleType: each(n.elements as readonly DynNode[]); return;
    case DynSyntaxKind.BindingElement: opt(n.propertyName as DynNode); opt(n.name as DynNode); opt(n.initializer as DynNode); return;
    case DynSyntaxKind.Parameter: opt(n.name as DynNode); opt(n.type as DynNode); opt(n.initializer as DynNode); return;
    case DynSyntaxKind.ObjectLiteralExpression: each(n.properties as readonly DynNode[]); return;
    case DynSyntaxKind.PropertyAssignment: opt(n.name as DynNode); opt(n.initializer as DynNode); return;
    case DynSyntaxKind.ShorthandPropertyAssignment: opt(n.name as DynNode); return;
    case DynSyntaxKind.PropertyAccessExpression: opt(n.expression as DynNode); opt(n.name as DynNode); return;
    case DynSyntaxKind.ElementAccessExpression: opt(n.expression as DynNode); opt(n.argumentExpression as DynNode); return;
    case DynSyntaxKind.CallExpression:
    case DynSyntaxKind.NewExpression: opt(n.expression as DynNode); each(n.typeArguments as readonly DynNode[]); each(n.arguments as readonly DynNode[]); return;
    case DynSyntaxKind.TaggedTemplateExpression: opt(n.tag as DynNode); each(n.typeArguments as readonly DynNode[]); opt(n.template as DynNode); return;
    case DynSyntaxKind.TemplateExpression: each(n.templateSpans as readonly DynNode[]); return;
    case DynSyntaxKind.TemplateSpan: opt(n.expression as DynNode); return;
    case DynSyntaxKind.ArrowFunction: each(n.parameters as readonly DynNode[]); opt(n.type as DynNode); opt(n.body as DynNode); return;
    case DynSyntaxKind.BinaryExpression: opt(n.left as DynNode); opt(n.right as DynNode); return;
    case DynSyntaxKind.PrefixUnaryExpression:
    case DynSyntaxKind.PostfixUnaryExpression: opt(n.operand as DynNode); return;
    case DynSyntaxKind.ConditionalExpression: opt(n.condition as DynNode); opt(n.whenTrue as DynNode); opt(n.whenFalse as DynNode); return;
    case DynSyntaxKind.AsExpression:
    case DynSyntaxKind.SatisfiesExpression:
    case DynSyntaxKind.TypeAssertionExpression: opt(n.expression as DynNode); opt(n.type as DynNode); return;
    case DynSyntaxKind.TypeReference: opt(n.typeName as DynNode); each(n.typeArguments as readonly DynNode[]); return;
    case DynSyntaxKind.QualifiedName: opt(n.left as DynNode); opt(n.right as DynNode); return;
    case DynSyntaxKind.ArrayType: opt(n.elementType as DynNode); return;
    case DynSyntaxKind.UnionType:
    case DynSyntaxKind.IntersectionType: each(n.types as readonly DynNode[]); return;
    case DynSyntaxKind.ParenthesizedType:
    case DynSyntaxKind.TypeOperator: opt(n.type as DynNode); return;
    case DynSyntaxKind.TypeLiteral: each(n.members as readonly DynNode[]); return;
    case DynSyntaxKind.PropertySignature: opt(n.name as DynNode); opt(n.type as DynNode); return;
    case DynSyntaxKind.FunctionType:
    case DynSyntaxKind.ConstructorType: each(n.parameters as readonly DynNode[]); opt(n.type as DynNode); return;
    case DynSyntaxKind.IndexedAccessType: opt(n.objectType as DynNode); opt(n.indexType as DynNode); return;
    case DynSyntaxKind.ConditionalType: opt(n.checkType as DynNode); opt(n.extendsType as DynNode); opt(n.trueType as DynNode); opt(n.falseType as DynNode); return;
    default: return;
  }
}
