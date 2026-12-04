/** Zero-dependency AST types and traversal helpers for the dynamic workflow DSL. */

export const DynNodeFlags = {
  None: 0,
  Let: 1 << 0,
  Const: 1 << 1,
  OptionalChain: 1 << 2,
} as const;

export const DynSyntaxKind = {
  // Tokens & operators
  EndOfFile: "EndOfFile",
  Identifier: "Identifier",
  NumericLiteral: "NumericLiteral",
  StringLiteral: "StringLiteral",
  NoSubstitutionTemplateLiteral: "NoSubstitutionTemplateLiteral",
  RegularExpressionLiteral: "RegularExpressionLiteral",
  TemplateHead: "TemplateHead",
  TemplateMiddle: "TemplateMiddle",
  TemplateTail: "TemplateTail",
  // Keywords used as node/operator kinds
  TrueKeyword: "TrueKeyword",
  FalseKeyword: "FalseKeyword",
  NullKeyword: "NullKeyword",
  ThisKeyword: "ThisKeyword",
  SuperKeyword: "SuperKeyword",
  AsyncKeyword: "AsyncKeyword",
  AwaitKeyword: "AwaitKeyword",
  ExportKeyword: "ExportKeyword",
  DeclareKeyword: "DeclareKeyword",
  ExtendsKeyword: "ExtendsKeyword",
  ImplementsKeyword: "ImplementsKeyword",
  InKeyword: "InKeyword",
  InstanceOfKeyword: "InstanceOfKeyword",
  TypeOfKeyword: "TypeOfKeyword",
  VoidKeyword: "VoidKeyword",
  DeleteKeyword: "DeleteKeyword",
  ReadonlyKeyword: "ReadonlyKeyword",
  KeyOfKeyword: "KeyOfKeyword",
  StringKeyword: "StringKeyword",
  NumberKeyword: "NumberKeyword",
  BooleanKeyword: "BooleanKeyword",
  UndefinedKeyword: "UndefinedKeyword",
  AnyKeyword: "AnyKeyword",
  UnknownKeyword: "UnknownKeyword",
  NeverKeyword: "NeverKeyword",
  ObjectKeyword: "ObjectKeyword",
  SymbolKeyword: "SymbolKeyword",
  BigIntKeyword: "BigIntKeyword",
  // Punctuation / operator tokens
  QuestionDotToken: "QuestionDotToken",
  DotDotDotToken: "DotDotDotToken",
  QuestionToken: "QuestionToken",
  ExclamationToken: "ExclamationToken",
  TildeToken: "TildeToken",
  PlusToken: "PlusToken",
  MinusToken: "MinusToken",
  PlusPlusToken: "PlusPlusToken",
  MinusMinusToken: "MinusMinusToken",
  AsteriskToken: "AsteriskToken",
  AsteriskAsteriskToken: "AsteriskAsteriskToken",
  SlashToken: "SlashToken",
  PercentToken: "PercentToken",
  LessThanToken: "LessThanToken",
  LessThanEqualsToken: "LessThanEqualsToken",
  GreaterThanToken: "GreaterThanToken",
  GreaterThanEqualsToken: "GreaterThanEqualsToken",
  LessThanLessThanToken: "LessThanLessThanToken",
  GreaterThanGreaterThanToken: "GreaterThanGreaterThanToken",
  GreaterThanGreaterThanGreaterThanToken: "GreaterThanGreaterThanGreaterThanToken",
  EqualsEqualsToken: "EqualsEqualsToken",
  EqualsEqualsEqualsToken: "EqualsEqualsEqualsToken",
  ExclamationEqualsToken: "ExclamationEqualsToken",
  ExclamationEqualsEqualsToken: "ExclamationEqualsEqualsToken",
  AmpersandToken: "AmpersandToken",
  BarToken: "BarToken",
  CaretToken: "CaretToken",
  AmpersandAmpersandToken: "AmpersandAmpersandToken",
  BarBarToken: "BarBarToken",
  QuestionQuestionToken: "QuestionQuestionToken",
  EqualsToken: "EqualsToken",
  PlusEqualsToken: "PlusEqualsToken",
  MinusEqualsToken: "MinusEqualsToken",
  AsteriskEqualsToken: "AsteriskEqualsToken",
  AsteriskAsteriskEqualsToken: "AsteriskAsteriskEqualsToken",
  SlashEqualsToken: "SlashEqualsToken",
  PercentEqualsToken: "PercentEqualsToken",
  LessThanLessThanEqualsToken: "LessThanLessThanEqualsToken",
  GreaterThanGreaterThanEqualsToken: "GreaterThanGreaterThanEqualsToken",
  GreaterThanGreaterThanGreaterThanEqualsToken: "GreaterThanGreaterThanGreaterThanEqualsToken",
  AmpersandEqualsToken: "AmpersandEqualsToken",
  BarEqualsToken: "BarEqualsToken",
  CaretEqualsToken: "CaretEqualsToken",
  AmpersandAmpersandEqualsToken: "AmpersandAmpersandEqualsToken",
  BarBarEqualsToken: "BarBarEqualsToken",
  QuestionQuestionEqualsToken: "QuestionQuestionEqualsToken",
  CommaToken: "CommaToken",
  // Structural AST nodes
  SourceFile: "SourceFile",
  Block: "Block",
  EmptyStatement: "EmptyStatement",
  VariableStatement: "VariableStatement",
  VariableDeclarationList: "VariableDeclarationList",
  VariableDeclaration: "VariableDeclaration",
  ExpressionStatement: "ExpressionStatement",
  IfStatement: "IfStatement",
  DoStatement: "DoStatement",
  WhileStatement: "WhileStatement",
  ForStatement: "ForStatement",
  ForOfStatement: "ForOfStatement",
  ForInStatement: "ForInStatement",
  ContinueStatement: "ContinueStatement",
  BreakStatement: "BreakStatement",
  ReturnStatement: "ReturnStatement",
  SwitchStatement: "SwitchStatement",
  CaseBlock: "CaseBlock",
  CaseClause: "CaseClause",
  DefaultClause: "DefaultClause",
  TryStatement: "TryStatement",
  CatchClause: "CatchClause",
  ThrowStatement: "ThrowStatement",
  LabeledStatement: "LabeledStatement",
  DebuggerStatement: "DebuggerStatement",
  WithStatement: "WithStatement",
  FunctionDeclaration: "FunctionDeclaration",
  ClassDeclaration: "ClassDeclaration",
  ImportDeclaration: "ImportDeclaration",
  ExportDeclaration: "ExportDeclaration",
  InterfaceDeclaration: "InterfaceDeclaration",
  TypeAliasDeclaration: "TypeAliasDeclaration",
  HeritageClause: "HeritageClause",
  ExpressionWithTypeArguments: "ExpressionWithTypeArguments",
  TypeParameter: "TypeParameter",
  // Bindings & Parameters
  ArrayBindingPattern: "ArrayBindingPattern",
  ObjectBindingPattern: "ObjectBindingPattern",
  BindingElement: "BindingElement",
  OmittedExpression: "OmittedExpression",
  Parameter: "Parameter",
  // Types
  TypeReference: "TypeReference",
  QualifiedName: "QualifiedName",
  ArrayType: "ArrayType",
  TupleType: "TupleType",
  UnionType: "UnionType",
  IntersectionType: "IntersectionType",
  ParenthesizedType: "ParenthesizedType",
  LiteralType: "LiteralType",
  TypeLiteral: "TypeLiteral",
  PropertySignature: "PropertySignature",
  UnsupportedTypeElement: "UnsupportedTypeElement",
  FunctionType: "FunctionType",
  ConstructorType: "ConstructorType",
  TypeOperator: "TypeOperator",
  TypeQuery: "TypeQuery",
  IndexedAccessType: "IndexedAccessType",
  ConditionalType: "ConditionalType",
  // Expressions
  ParenthesizedExpression: "ParenthesizedExpression",
  ArrayLiteralExpression: "ArrayLiteralExpression",
  ObjectLiteralExpression: "ObjectLiteralExpression",
  PropertyAssignment: "PropertyAssignment",
  ShorthandPropertyAssignment: "ShorthandPropertyAssignment",
  SpreadAssignment: "SpreadAssignment",
  MethodDeclaration: "MethodDeclaration",
  ComputedPropertyName: "ComputedPropertyName",
  SpreadElement: "SpreadElement",
  PropertyAccessExpression: "PropertyAccessExpression",
  ElementAccessExpression: "ElementAccessExpression",
  CallExpression: "CallExpression",
  NewExpression: "NewExpression",
  TaggedTemplateExpression: "TaggedTemplateExpression",
  TemplateExpression: "TemplateExpression",
  TemplateSpan: "TemplateSpan",
  ArrowFunction: "ArrowFunction",
  FunctionExpression: "FunctionExpression",
  ClassExpression: "ClassExpression",
  BinaryExpression: "BinaryExpression",
  PrefixUnaryExpression: "PrefixUnaryExpression",
  PostfixUnaryExpression: "PostfixUnaryExpression",
  ConditionalExpression: "ConditionalExpression",
  TypeOfExpression: "TypeOfExpression",
  VoidExpression: "VoidExpression",
  DeleteExpression: "DeleteExpression",
  AwaitExpression: "AwaitExpression",
  AsExpression: "AsExpression",
  SatisfiesExpression: "SatisfiesExpression",
  TypeAssertionExpression: "TypeAssertionExpression",
  NonNullExpression: "NonNullExpression",
  CommaListExpression: "CommaListExpression",
} as const;

export type DynSyntaxKind = (typeof DynSyntaxKind)[keyof typeof DynSyntaxKind];

export interface DynParseDiagnostic {
  code: number;
  message: string;
  start: number;
}

export interface DynNode {
  readonly kind: DynSyntaxKind;
  readonly start: number;
  readonly end: number;
  readonly flags?: number;
}

export interface DynToken extends DynNode {}
export interface DynIdentifier extends DynNode { readonly kind: typeof DynSyntaxKind.Identifier; readonly text: string }
export interface DynStringLiteral extends DynNode { readonly kind: typeof DynSyntaxKind.StringLiteral | typeof DynSyntaxKind.NoSubstitutionTemplateLiteral; readonly text: string }
export interface DynNumericLiteral extends DynNode { readonly kind: typeof DynSyntaxKind.NumericLiteral; readonly text: string }
export interface DynComputedPropertyName extends DynNode { readonly kind: typeof DynSyntaxKind.ComputedPropertyName; readonly expression: DynExpression }
export type DynPropertyName = DynIdentifier | DynStringLiteral | DynNumericLiteral | DynComputedPropertyName;
export type DynEntityName = DynIdentifier | DynQualifiedName;
export interface DynQualifiedName extends DynNode { readonly kind: typeof DynSyntaxKind.QualifiedName; readonly left: DynEntityName; readonly right: DynIdentifier }
export interface DynTypeParameter extends DynNode { readonly kind: typeof DynSyntaxKind.TypeParameter; readonly name: DynIdentifier }
export interface DynExpressionWithTypeArguments extends DynNode { readonly kind: typeof DynSyntaxKind.ExpressionWithTypeArguments; readonly expression: DynExpression; readonly typeArguments?: readonly DynTypeNode[] }
export interface DynHeritageClause extends DynNode { readonly kind: typeof DynSyntaxKind.HeritageClause; readonly token: DynSyntaxKind; readonly types: readonly DynExpressionWithTypeArguments[] }

export type DynBindingName = DynIdentifier | DynArrayBindingPattern | DynObjectBindingPattern;
export interface DynOmittedExpression extends DynNode { readonly kind: typeof DynSyntaxKind.OmittedExpression }
export interface DynBindingElement extends DynNode {
  readonly kind: typeof DynSyntaxKind.BindingElement;
  readonly dotDotDotToken?: DynToken;
  readonly propertyName?: DynPropertyName;
  readonly name: DynBindingName;
  readonly initializer?: DynExpression;
}
export interface DynArrayBindingPattern extends DynNode { readonly kind: typeof DynSyntaxKind.ArrayBindingPattern; readonly elements: readonly (DynBindingElement | DynOmittedExpression)[] }
export interface DynObjectBindingPattern extends DynNode { readonly kind: typeof DynSyntaxKind.ObjectBindingPattern; readonly elements: readonly DynBindingElement[] }
export interface DynParameterDeclaration extends DynNode {
  readonly kind: typeof DynSyntaxKind.Parameter;
  readonly dotDotDotToken?: DynToken;
  readonly name: DynBindingName;
  readonly questionToken?: DynToken;
  readonly type?: DynTypeNode;
  readonly initializer?: DynExpression;
}

export interface DynPropertySignature extends DynNode {
  readonly kind: typeof DynSyntaxKind.PropertySignature;
  readonly name: DynPropertyName;
  readonly questionToken?: DynToken;
  readonly type?: DynTypeNode;
}
export interface DynUnsupportedTypeElement extends DynNode { readonly kind: typeof DynSyntaxKind.UnsupportedTypeElement }
export type DynTypeElement = DynPropertySignature | DynUnsupportedTypeElement;

export type DynTypeNode =
  | DynNode & { readonly kind: typeof DynSyntaxKind.StringKeyword | typeof DynSyntaxKind.NumberKeyword | typeof DynSyntaxKind.BooleanKeyword | typeof DynSyntaxKind.NullKeyword | typeof DynSyntaxKind.UndefinedKeyword | typeof DynSyntaxKind.VoidKeyword | typeof DynSyntaxKind.AnyKeyword | typeof DynSyntaxKind.UnknownKeyword | typeof DynSyntaxKind.NeverKeyword | typeof DynSyntaxKind.ObjectKeyword | typeof DynSyntaxKind.SymbolKeyword | typeof DynSyntaxKind.BigIntKeyword }
  | DynNode & { readonly kind: typeof DynSyntaxKind.LiteralType; readonly literal: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TypeReference; readonly typeName: DynEntityName; readonly typeArguments?: readonly DynTypeNode[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ArrayType; readonly elementType: DynTypeNode }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TupleType; readonly elements: readonly DynTypeNode[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.UnionType | typeof DynSyntaxKind.IntersectionType; readonly types: readonly DynTypeNode[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ParenthesizedType; readonly type: DynTypeNode }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TypeLiteral; readonly members: readonly DynTypeElement[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.FunctionType | typeof DynSyntaxKind.ConstructorType; readonly parameters: readonly DynParameterDeclaration[]; readonly type: DynTypeNode }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TypeOperator; readonly operator: DynSyntaxKind; readonly type: DynTypeNode }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TypeQuery; readonly exprName: DynEntityName }
  | DynNode & { readonly kind: typeof DynSyntaxKind.IndexedAccessType; readonly objectType: DynTypeNode; readonly indexType: DynTypeNode }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ConditionalType; readonly checkType: DynTypeNode; readonly extendsType: DynTypeNode; readonly trueType: DynTypeNode; readonly falseType: DynTypeNode };

export interface DynVariableDeclaration extends DynNode {
  readonly kind: typeof DynSyntaxKind.VariableDeclaration;
  readonly name: DynBindingName;
  readonly type?: DynTypeNode;
  readonly initializer?: DynExpression;
}
export interface DynVariableDeclarationList extends DynNode {
  readonly kind: typeof DynSyntaxKind.VariableDeclarationList;
  readonly flags: number;
  readonly declarations: readonly DynVariableDeclaration[];
}
export type DynForInitializer = DynVariableDeclarationList | DynExpression;
export interface DynBlock extends DynNode { readonly kind: typeof DynSyntaxKind.Block; readonly statements: readonly DynStatement[] }
export interface DynCaseClause extends DynNode { readonly kind: typeof DynSyntaxKind.CaseClause; readonly expression: DynExpression; readonly statements: readonly DynStatement[] }
export interface DynDefaultClause extends DynNode { readonly kind: typeof DynSyntaxKind.DefaultClause; readonly statements: readonly DynStatement[] }
export interface DynCatchClause extends DynNode { readonly kind: typeof DynSyntaxKind.CatchClause; readonly variableDeclaration?: DynVariableDeclaration; readonly block: DynBlock }
export interface DynInterfaceDeclaration extends DynNode {
  readonly kind: typeof DynSyntaxKind.InterfaceDeclaration;
  readonly modifiers?: readonly DynToken[];
  readonly name: DynIdentifier;
  readonly typeParameters?: readonly DynTypeParameter[];
  readonly heritageClauses?: readonly DynHeritageClause[];
  readonly members: readonly DynTypeElement[];
}
export interface DynTypeAliasDeclaration extends DynNode {
  readonly kind: typeof DynSyntaxKind.TypeAliasDeclaration;
  readonly modifiers?: readonly DynToken[];
  readonly name: DynIdentifier;
  readonly typeParameters?: readonly DynTypeParameter[];
  readonly type: DynTypeNode;
}

export type DynStatement =
  | DynBlock
  | DynNode & { readonly kind: typeof DynSyntaxKind.EmptyStatement }
  | DynNode & { readonly kind: typeof DynSyntaxKind.VariableStatement; readonly modifiers?: readonly DynToken[]; readonly declarationList: DynVariableDeclarationList }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ExpressionStatement; readonly expression: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ReturnStatement; readonly expression?: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.IfStatement; readonly expression: DynExpression; readonly thenStatement: DynStatement; readonly elseStatement?: DynStatement }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ForStatement; readonly initializer?: DynForInitializer; readonly condition?: DynExpression; readonly incrementor?: DynExpression; readonly statement: DynStatement }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ForOfStatement; readonly awaitModifier?: DynToken; readonly initializer: DynForInitializer; readonly expression: DynExpression; readonly statement: DynStatement }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ForInStatement; readonly initializer: DynForInitializer; readonly expression: DynExpression; readonly statement: DynStatement }
  | DynNode & { readonly kind: typeof DynSyntaxKind.WhileStatement; readonly expression: DynExpression; readonly statement: DynStatement }
  | DynNode & { readonly kind: typeof DynSyntaxKind.DoStatement; readonly statement: DynStatement; readonly expression: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.SwitchStatement; readonly expression: DynExpression; readonly caseBlock: { readonly clauses: readonly (DynCaseClause | DynDefaultClause)[] } }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TryStatement; readonly tryBlock: DynBlock; readonly catchClause?: DynCatchClause; readonly finallyBlock?: DynBlock }
  | DynNode & { readonly kind: typeof DynSyntaxKind.BreakStatement | typeof DynSyntaxKind.ContinueStatement; readonly label?: DynIdentifier }
  | DynInterfaceDeclaration
  | DynTypeAliasDeclaration
  | DynNode & { readonly kind: typeof DynSyntaxKind.ThrowStatement | typeof DynSyntaxKind.LabeledStatement | typeof DynSyntaxKind.DebuggerStatement | typeof DynSyntaxKind.WithStatement | typeof DynSyntaxKind.FunctionDeclaration | typeof DynSyntaxKind.ClassDeclaration | typeof DynSyntaxKind.ImportDeclaration | typeof DynSyntaxKind.ExportDeclaration };

export interface DynPropertyAssignment extends DynNode { readonly kind: typeof DynSyntaxKind.PropertyAssignment; readonly name: DynPropertyName; readonly initializer: DynExpression }
export interface DynShorthandPropertyAssignment extends DynNode { readonly kind: typeof DynSyntaxKind.ShorthandPropertyAssignment; readonly name: DynIdentifier }
export interface DynSpreadAssignment extends DynNode { readonly kind: typeof DynSyntaxKind.SpreadAssignment; readonly expression: DynExpression }
export interface DynMethodDeclaration extends DynNode { readonly kind: typeof DynSyntaxKind.MethodDeclaration; readonly name: DynPropertyName }
export type DynObjectLiteralElement = DynPropertyAssignment | DynShorthandPropertyAssignment | DynSpreadAssignment | DynMethodDeclaration;
export interface DynTemplateSpan extends DynNode { readonly kind: typeof DynSyntaxKind.TemplateSpan; readonly expression: DynExpression; readonly literal: DynNode & { readonly text: string } }
export interface DynCallExpression extends DynNode {
  readonly kind: typeof DynSyntaxKind.CallExpression;
  readonly expression: DynExpression;
  readonly questionDotToken?: DynToken;
  readonly typeArguments?: readonly DynTypeNode[];
  readonly arguments: readonly DynExpression[];
}
export interface DynPropertyAccessExpression extends DynNode {
  readonly kind: typeof DynSyntaxKind.PropertyAccessExpression;
  readonly expression: DynExpression;
  readonly questionDotToken?: DynToken;
  readonly name: DynIdentifier;
}
export interface DynElementAccessExpression extends DynNode {
  readonly kind: typeof DynSyntaxKind.ElementAccessExpression;
  readonly expression: DynExpression;
  readonly questionDotToken?: DynToken;
  readonly argumentExpression?: DynExpression;
}
export interface DynArrowFunction extends DynNode {
  readonly kind: typeof DynSyntaxKind.ArrowFunction;
  readonly modifiers?: readonly DynToken[];
  readonly parameters: readonly DynParameterDeclaration[];
  readonly type?: DynTypeNode;
  readonly body: DynBlock | DynExpression;
}
export interface DynBinaryExpression extends DynNode {
  readonly kind: typeof DynSyntaxKind.BinaryExpression;
  readonly left: DynExpression;
  readonly operatorToken: DynToken;
  readonly right: DynExpression;
}

export type DynExpression =
  | DynIdentifier | DynStringLiteral | DynNumericLiteral | DynOmittedExpression
  | DynNode & { readonly kind: typeof DynSyntaxKind.RegularExpressionLiteral; readonly text: string }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TrueKeyword | typeof DynSyntaxKind.FalseKeyword | typeof DynSyntaxKind.NullKeyword | typeof DynSyntaxKind.ThisKeyword | typeof DynSyntaxKind.SuperKeyword | typeof DynSyntaxKind.FunctionExpression | typeof DynSyntaxKind.ClassExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ArrayLiteralExpression; readonly elements: readonly DynExpression[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ObjectLiteralExpression; readonly properties: readonly DynObjectLiteralElement[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TemplateExpression; readonly head: DynNode & { readonly text: string }; readonly templateSpans: readonly DynTemplateSpan[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.SpreadElement; readonly expression: DynExpression }
  | DynPropertyAccessExpression | DynElementAccessExpression | DynCallExpression | DynArrowFunction | DynBinaryExpression
  | DynNode & { readonly kind: typeof DynSyntaxKind.NewExpression; readonly expression: DynExpression; readonly typeArguments?: readonly DynTypeNode[]; readonly arguments?: readonly DynExpression[] }
  | DynNode & { readonly kind: typeof DynSyntaxKind.TaggedTemplateExpression; readonly tag: DynExpression; readonly typeArguments?: readonly DynTypeNode[]; readonly template: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.PrefixUnaryExpression | typeof DynSyntaxKind.PostfixUnaryExpression; readonly operator: DynSyntaxKind; readonly operand: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ConditionalExpression; readonly condition: DynExpression; readonly whenTrue: DynExpression; readonly whenFalse: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.ParenthesizedExpression | typeof DynSyntaxKind.TypeOfExpression | typeof DynSyntaxKind.VoidExpression | typeof DynSyntaxKind.DeleteExpression | typeof DynSyntaxKind.AwaitExpression | typeof DynSyntaxKind.NonNullExpression; readonly expression: DynExpression }
  | DynNode & { readonly kind: typeof DynSyntaxKind.AsExpression | typeof DynSyntaxKind.SatisfiesExpression | typeof DynSyntaxKind.TypeAssertionExpression; readonly expression: DynExpression; readonly type: DynTypeNode }
  | DynNode & { readonly kind: typeof DynSyntaxKind.CommaListExpression; readonly elements: readonly DynExpression[] };

export interface DynSourceFile extends DynNode {
  readonly kind: typeof DynSyntaxKind.SourceFile;
  readonly text: string;
  readonly statements: readonly DynStatement[];
  readonly parseDiagnostics: readonly DynParseDiagnostic[];
  getLineAndCharacterOfPosition(pos: number): { line: number; character: number };
}

export { computeLineStarts, forEachChild, lineAndCharOf, nodeText } from "./dynamic-ast-walk.ts";
