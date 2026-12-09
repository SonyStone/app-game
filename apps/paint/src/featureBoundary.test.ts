import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Architecture fitness test for `apps/paint/src`.
 *
 * Every folder under `features/` is a feature whose `index.ts` is its contract. Code outside a feature (another
 * feature, a variant, `shared/`, `app/`, `pressure/` or `main.tsx`) reaches it only through that contract, and
 * features depend on each other in one direction. Tests count as well: a test that needs another feature's internals
 * belongs to that feature.
 */
describe('feature boundaries', () => {
  const graph = scanSources(sourceRoot);

  it('imports other features only through their index.ts', () => {
    const deep = graph.edges
      .filter((edge) => isDeepFeatureImport(edge) && !deepImportAllowlist.has(`${edge.from} -> ${edge.to}`))
      .map((edge) => `${edge.from}:${edge.line} (${edge.kind}) -> ${edge.to}`);

    expect(deep).toEqual([]);
  });

  it('keeps every deep-import allowlist entry in use', () => {
    const used = new Set(graph.edges.filter(isDeepFeatureImport).map((edge) => `${edge.from} -> ${edge.to}`));

    expect([...deepImportAllowlist].filter((entry) => !used.has(entry))).toEqual([]);
  });

  it('does not import its own feature through the index.ts', () => {
    const selfBarrel = graph.edges
      .filter((edge) => isFeatureIndex(edge.to) && ownerOf(edge.from) === ownerOf(edge.to))
      .map((edge) => `${edge.from}:${edge.line} -> ${edge.to}`);

    expect(selfBarrel).toEqual([]);
  });

  it('has no value import cycles between features', () => {
    expect(ownerCycles(graph.edges.filter((edge) => !edge.typeOnly))).toEqual([]);
  });

  it('has no type-only import cycles between features', () => {
    expect(ownerCycles(graph.edges)).toEqual([]);
  });

  it('notices a planted deep import and a planted cycle', () => {
    const planted: Edge[] = [
      { from: 'features/color/x.ts', to: 'features/brush/BrushPanel.tsx', line: 1, kind: 'import', typeOnly: true },
      { from: 'features/brush/y.ts', to: 'features/color/index.ts', line: 1, kind: 'import', typeOnly: false },
    ];

    expect(planted.filter(isDeepFeatureImport)).toHaveLength(1);
    expect(ownerCycles(planted.filter((edge) => !edge.typeOnly))).toEqual([]);
    expect(ownerCycles(planted)).toEqual(['features/brush <-> features/color']);
  });

  // Follow-up task "replace the package export wildcards" (Paint architecture v2, phase 2): Lab still imports
  // `@app-game/paint/features/*` and `@app-game/paint-core/*` deep paths, so the wildcards stay until that task lands.
  it.todo('exposes no wildcard package exports from @app-game/paint and @app-game/paint-core', () => {
    for (const manifest of ['../package.json', '../../../packages/paint-core/package.json']) {
      const { exports } = JSON.parse(readFileSync(resolve(sourceRoot, manifest), 'utf8')) as {
        exports?: Record<string, unknown>;
      };

      expect(Object.keys(exports ?? {}).filter((key) => key.includes('*'))).toEqual([]);
    }
  });
});

/**
 * Deep imports that stay on purpose, keyed `from -> to` with paths relative to `src/`. Each entry needs a comment
 * saying why the owning feature's index.ts cannot serve it.
 */
const deepImportAllowlist = new Set<string>([
  // The drawing engine's worker recipe mounts the engine halves of these features. Their index.ts files also carry the
  // editor halves (Solid UI and CSS modules); importing those barrels into the worker adds ~5 KB to the worker bundle
  // and emits a CSS asset for it, so the recipe imports the realm-neutral edit modules directly.
  'features/engine/StudioApplication.tsx -> features/fill/fillEdit.ts',
  'features/engine/StudioApplication.tsx -> features/frames/framesFeature.ts',
  'features/engine/StudioApplication.tsx -> features/gradient/gradientEdit.ts',
  'features/engine/StudioApplication.tsx -> features/local-undo/localUndoEdit.ts',
  'features/engine/StudioApplication.tsx -> features/selection/selectionEdit.ts',
  'features/engine/StudioApplication.tsx -> features/transform/transformEdit.ts',

  // jsdom has no WebGPU or OffscreenCanvas, so these tests replace the engine's transport module, which
  // `createPaintEngine` imports internally; mocking the engine's index.ts would not reach that import. Their types
  // come from the index.
  'features/layer-thumbnails/createLayerThumbnails.test.tsx -> features/engine/openPaintTransport.ts',
  'features/session/engineAssembly.test.tsx -> features/engine/openPaintTransport.ts',
  'variants/lego/LegoStudio.test.tsx -> features/engine/openPaintTransport.ts',
  'variants/lego/debug/legoDebug.test.tsx -> features/engine/openPaintTransport.ts',
  'variants/lego/sessionFeatures.test.tsx -> features/engine/openPaintTransport.ts'
]);

const sourceRoot = dirname(fileURLToPath(import.meta.url));

/** One module reference between two source files, with paths relative to `src/`. */
type Edge = {
  from: string;
  to: string;
  line: number;
  /** `import`, `export`, `import()`, `import type`, or the `vi.*` call that names the path. */
  kind: string;
  /** True when the reference erases at compile time. */
  typeOnly: boolean;
};

/** Collects every resolvable relative module reference between files under `root`. */
function scanSources(root: string) {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|tsx)$/.test(file) && !file.endsWith('.d.ts'))
    .map((file) => join(root, file));
  const edges: Edge[] = [];

  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

    for (const reference of moduleReferences(source)) {
      const target = resolveModule(file, reference.specifier);

      if (!target) {
        continue;
      }

      edges.push({
        from: relative(root, file),
        to: relative(root, target),
        line: source.getLineAndCharacterOfPosition(reference.node.getStart(source)).line + 1,
        kind: reference.kind,
        typeOnly: reference.typeOnly
      });
    }
  }

  return { files, edges };
}

/** Finds static, type, dynamic and mocked module paths in one source file. */
function moduleReferences(source: ts.SourceFile) {
  const references: { node: ts.Node; specifier: string; kind: string; typeOnly: boolean }[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      references.push({
        node,
        specifier: node.moduleSpecifier.text,
        kind: 'import',
        typeOnly: isTypeOnlyImport(node.importClause)
      });
    }

    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause !== undefined && ts.isNamedExports(clause) && clause.elements.every((element) => element.isTypeOnly));
      references.push({ node, specifier: node.moduleSpecifier.text, kind: 'export', typeOnly });
    }

    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      references.push({ node, specifier: node.argument.literal.text, kind: 'import type', typeOnly: true });
    }

    if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      const callee = node.expression.getText(source);

      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && first && ts.isStringLiteralLike(first)) {
        references.push({ node, specifier: first.text, kind: 'import()', typeOnly: false });
      }

      if (/^vi\.(mock|doMock|unmock|importActual|importMock)$/.test(callee) && first && ts.isStringLiteralLike(first)) {
        references.push({ node, specifier: first.text, kind: callee, typeOnly: false });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return references;
}

function isTypeOnlyImport(clause: ts.ImportClause | undefined) {
  if (!clause) {
    return false;
  }

  if (clause.isTypeOnly) {
    return true;
  }

  const bindings = clause.namedBindings;

  return (
    !clause.name &&
    bindings !== undefined &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((element) => element.isTypeOnly)
  );
}

/** Resolves a relative specifier the way Vite does for this app; package specifiers are outside the check. */
function resolveModule(from: string, specifier: string) {
  if (!specifier.startsWith('.')) {
    return undefined;
  }

  const base = resolve(dirname(from), specifier);

  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
    .map((suffix) => base + suffix)
    .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

/** The unit a file belongs to: `features/<name>`, `variants/<name>`, or the top-level folder or file. */
function ownerOf(file: string) {
  const [folder = '', name] = file.split('/');

  if ((folder === 'features' || folder === 'variants') && name) {
    return `${folder}/${name}`;
  }

  return folder;
}

function isFeatureIndex(file: string) {
  return /^features\/[^/]+\/index\.tsx?$/.test(file);
}

function isDeepFeatureImport(edge: Edge) {
  return edge.to.startsWith('features/') && ownerOf(edge.from) !== ownerOf(edge.to) && !isFeatureIndex(edge.to);
}

/** Lists each group of owners that reach each other through imports (a strongly connected component). */
function ownerCycles(edges: Edge[]) {
  const next = new Map<string, Set<string>>();

  for (const edge of edges) {
    const from = ownerOf(edge.from);
    const to = ownerOf(edge.to);

    if (from !== to) {
      next.set(from, (next.get(from) ?? new Set()).add(to));
    }
  }

  return stronglyConnected(next)
    .filter((group) => group.length > 1)
    .map((group) => group.sort().join(' <-> '))
    .sort();
}

/** Tarjan's algorithm over the owner graph. */
function stronglyConnected(next: Map<string, Set<string>>) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];

  const connect = (node: string) => {
    index.set(node, index.size);
    low.set(node, index.get(node)!);
    stack.push(node);
    onStack.add(node);

    for (const target of next.get(node) ?? []) {
      if (!index.has(target)) {
        connect(target);
        low.set(node, Math.min(low.get(node)!, low.get(target)!));
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node)!, index.get(target)!));
      }
    }

    if (low.get(node) === index.get(node)) {
      const group: string[] = [];
      let member: string;

      do {
        member = stack.pop()!;
        onStack.delete(member);
        group.push(member);
      } while (member !== node);

      groups.push(group);
    }
  };

  for (const node of [...next.keys()].sort()) {
    if (!index.has(node)) {
      connect(node);
    }
  }

  return groups;
}
